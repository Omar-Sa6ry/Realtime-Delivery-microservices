import { createHash, randomInt, randomUUID } from 'crypto';
import {
  Injectable,
  BadRequestException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import { User } from '../../common/database/entities/user.entity';
import { Outbox } from '../../common/database/entities/outbox.entity';
import { BcryptPasswordHasher } from '../../common/security/bcrypt-password.hasher';
import {
  JwtTokenProvider,
  REFRESH_TOKEN_TTL_SECONDS,
} from '../../common/security/jwt-token.provider';
import { RedisSessionRepository } from '../../common/database/repositories/redis-session.repository';
import { OutboxWorkerService } from '../../common/messaging/outbox-worker.service';
import { NotificationService, ChannelType } from '@bts-soft/core';
import {
  Role,
  rolePermissionsMap,
  KafkaService,
  UserKafkaTopics,
} from '@delivery-micro/shard';
import { UserFactory } from './user.factory';
import { I18nService } from 'nestjs-i18n';
import { UserRabbitMQPublisher } from '../rabbitmq/rabbitmq.publisher';
import {
  RegisterInput,
  LoginInput,
  ForgetPasswordInput,
  ResetPasswordInput,
  RefreshTokenInput,
  AuthPayloadType,
} from './dto/auth.types';

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly passwordHasher: BcryptPasswordHasher,
    private readonly tokenProvider: JwtTokenProvider,
    private readonly sessionRepo: RedisSessionRepository,
    private readonly dataSource: DataSource,
    private readonly outboxWorkerService: OutboxWorkerService,
    private readonly notificationService: NotificationService,
    private readonly kafkaService: KafkaService,
    private readonly userFactory: UserFactory,
    private readonly i18n: I18nService,
    private readonly rabbitmqPublisher?: UserRabbitMQPublisher,
  ) {}

  async register(input: RegisterInput): Promise<AuthPayloadType> {
    const email = input.email.toLowerCase().trim();
    const { password, firstName, lastName, phoneNumber, imageUrl } = input;

    const [existingPhone, existingEmail] = await Promise.all([
      phoneNumber
        ? this.userRepo.findOne({ where: { phoneNumber } })
        : Promise.resolve(null),
      this.userRepo.findOne({ where: { email } }),
    ]);
    if (existingEmail)
      throw new BadRequestException(this.i18n.t('user.EMAIL_EXISTED'));
    if (existingPhone)
      throw new BadRequestException(this.i18n.t('user.PHONE_EXISTED'));

    if (imageUrl && !isHttpUrl(imageUrl)) {
      throw new BadRequestException(this.i18n.t('user.INVALID_IMAGE_URL'));
    }

    const hashedPassword = await this.passwordHasher.hash(password);

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    let savedUser: User;
    let outboxId: string;

    try {
      if (this.dataSource.options?.type === 'postgres') {
        await queryRunner.query('SELECT pg_advisory_xact_lock(742910384)');
      }
      const totalUsers = await queryRunner.manager.count(User);
      const role = totalUsers === 0 ? Role.ADMIN : Role.USER;

      const user = this.userFactory.createUser(
        email,
        hashedPassword,
        firstName,
        lastName,
        role,
        phoneNumber,
        imageUrl,
      );

      savedUser = await queryRunner.manager.save(user);

      const outbox = new Outbox();
      outbox.id = randomUUID();
      outbox.aggregateType = 'User';
      outbox.aggregateId = savedUser.id;
      outbox.eventType = 'user.registered';
      outbox.payload = {
        userId: savedUser.id,
        email: savedUser.email,
        firstName: savedUser.firstName,
        lastName: savedUser.lastName,
        role: savedUser.role,
        imageUrl: savedUser.imageUrl,
      };
      outbox.processed = false;

      const savedOutbox = await queryRunner.manager.save(outbox);
      outboxId = savedOutbox.id;

      await queryRunner.commitTransaction();
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }

    await this.outboxWorkerService.enqueueEvent(outboxId);

    try {
      await this.kafkaService.emit(
        UserKafkaTopics.USER_CREATED,
        UserKafkaTopics.USER_CREATED,
        {
          userId: savedUser.id,
          email: savedUser.email,
          firstName: savedUser.firstName,
          lastName: savedUser.lastName,
          role: savedUser.role,
          createdAt: savedUser.createdAt,
        },
      );
    } catch (err) {
      console.error('Failed to publish user.created Kafka event:', err);
    }

    if (this.rabbitmqPublisher) {
      await this.rabbitmqPublisher.publishUserCreated({
        id: savedUser.id,
        email: savedUser.email,
        firstName: savedUser.firstName,
        lastName: savedUser.lastName,
        role: savedUser.role,
        isActive: savedUser.isActive,
        createdAt: savedUser.createdAt,
      });
    }

    const sessionId = randomUUID();
    const permissions = rolePermissionsMap[savedUser.role] || [];

    const tokens = await this.tokenProvider.generateTokens({
      userId: savedUser.id,
      email: savedUser.email,
      role: savedUser.role,
      permissions,
      sessionId,
    });

    await this.sessionRepo.createSession(
      savedUser.id,
      sessionId,
      {
        userId: savedUser.id,
        email: savedUser.email,
        role: savedUser.role,
        sessionId,
        createdAt: new Date(),
        refreshTokenHash: hashToken(tokens.refreshToken),
      },
      REFRESH_TOKEN_TTL_SECONDS,
    );

    return {
      user: {
        id: savedUser.id,
        email: savedUser.email,
        firstName: savedUser.firstName,
        lastName: savedUser.lastName,
        phoneNumber: savedUser.phoneNumber,
        role: savedUser.role,
        isActive: savedUser.isActive,
        createdAt: savedUser.createdAt,
        imageUrl: savedUser.imageUrl,
        addresses: savedUser.addresses || [],
      },
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };
  }

  async login(input: LoginInput): Promise<AuthPayloadType> {
    const email = input.email.toLowerCase().trim();
    const user = await this.userRepo.findOne({ where: { email } });
    if (!user) {
      throw new UnauthorizedException(this.i18n.t('user.INVALID_CREDENTIALS'));
    }

    const isValidPassword = await this.passwordHasher.compare(
      input.password,
      user.passwordHash,
    );
    if (!isValidPassword) {
      throw new UnauthorizedException(this.i18n.t('user.INVALID_CREDENTIALS'));
    }

    if (!user.isActive) {
      throw new UnauthorizedException(this.i18n.t('user.INVALID_CREDENTIALS'));
    }

    const sessionId = randomUUID();
    const permissions = rolePermissionsMap[user.role] || [];

    const tokens = await this.tokenProvider.generateTokens({
      userId: user.id,
      email: user.email,
      role: user.role,
      permissions,
      sessionId,
    });

    await this.sessionRepo.createSession(
      user.id,
      sessionId,
      {
        userId: user.id,
        email: user.email,
        role: user.role,
        sessionId,
        createdAt: new Date(),
        refreshTokenHash: hashToken(tokens.refreshToken),
      },
      REFRESH_TOKEN_TTL_SECONDS,
    );

    return {
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        phoneNumber: user.phoneNumber,
        role: user.role,
        isActive: user.isActive,
        createdAt: user.createdAt,
        imageUrl: user.imageUrl,
        addresses: user.addresses || [],
      },
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };
  }

  async forgetPassword(input: ForgetPasswordInput): Promise<void> {
    const email = input.email.toLowerCase().trim();
    const user = await this.userRepo.findOne({ where: { email } });
    if (!user) {
      return;
    }

    const token = randomInt(100000, 1000000).toString(); // CSPRNG 6-digit code
    user.resetToken = hashToken(token);
    user.resetTokenExpiry = new Date(Date.now() + 15 * 60 * 1000); // 15 mins expiry

    await this.userRepo.save(user);

    this.notificationService
      .send(ChannelType.EMAIL, {
        recipientId: user.email,
        subject: 'Password Reset Code',
        body: 'Hi {{name}}, your password reset code is {{token}}.',
        context: { name: user.firstName, token },
      })
      .catch((err) =>
        console.error('Failed to send reset password email:', err),
      );

    this.kafkaService
      .emit(
        UserKafkaTopics.PASSWORD_RESET_REQUESTED,
        UserKafkaTopics.PASSWORD_RESET_REQUESTED,
        {
          userId: user.id,
          email: user.email,
          firstName: user.firstName,
        },
      )
      .catch((err) =>
        console.error('Failed to publish password_reset event:', err),
      );
  }

  async resetPassword(input: ResetPasswordInput): Promise<void> {
    const user = await this.userRepo.findOne({
      where: { resetToken: hashToken(input.token) },
    });
    if (
      !user ||
      !user.resetTokenExpiry ||
      user.resetTokenExpiry.getTime() < Date.now()
    ) {
      throw new BadRequestException(this.i18n.t('user.INVALID_RESET_TOKEN'));
    }

    const hashedPassword = await this.passwordHasher.hash(input.passwordNew);
    await this.userRepo.update(user.id, {
      passwordHash: hashedPassword,
      resetToken: null as unknown as string,
      resetTokenExpiry: null as unknown as Date,
    });
    await this.sessionRepo.revokeAllUserSessions(user.id);
  }

  async logout(userId: string, sessionId: string): Promise<void> {
    await this.sessionRepo.revokeSession(userId, sessionId);
  }

  async refreshToken(input: RefreshTokenInput): Promise<AuthPayloadType> {
    if (!input.refreshToken) {
      throw new UnauthorizedException(this.i18n.t('user.INVALID_TOKEN'));
    }
    const payload = await this.tokenProvider.verifyRefreshToken(
      input.refreshToken,
    );
    if (!payload || !payload.sessionId) {
      throw new UnauthorizedException(this.i18n.t('user.INVALID_TOKEN'));
    }

    const session = await this.sessionRepo.getSession(
      payload.userId,
      payload.sessionId,
    );
    if (!session) {
      throw new UnauthorizedException(this.i18n.t('user.SESSION_EXPIRED'));
    }

    if (
      session.refreshTokenHash &&
      session.refreshTokenHash !== hashToken(input.refreshToken)
    ) {
      await this.sessionRepo.revokeSession(payload.userId, payload.sessionId);
      throw new UnauthorizedException(this.i18n.t('user.INVALID_TOKEN'));
    }

    const user = await this.userRepo.findOne({ where: { id: payload.userId } });
    if (!user || !user.isActive) {
      throw new UnauthorizedException(this.i18n.t('user.NOT_FOUND'));
    }

    const permissions = rolePermissionsMap[user.role] || [];

    const tokens = await this.tokenProvider.generateTokens({
      userId: user.id,
      email: user.email,
      role: user.role,
      permissions,
      sessionId: payload.sessionId,
    });

    await this.sessionRepo.createSession(
      user.id,
      payload.sessionId,
      {
        userId: user.id,
        email: user.email,
        role: user.role,
        sessionId: payload.sessionId,
        createdAt: session.createdAt,
        refreshTokenHash: hashToken(tokens.refreshToken),
      },
      REFRESH_TOKEN_TTL_SECONDS,
    );

    return {
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        phoneNumber: user.phoneNumber,
        role: user.role,
        isActive: user.isActive,
        createdAt: user.createdAt,
        imageUrl: user.imageUrl,
        addresses: user.addresses || [],
      },
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };
  }
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}
