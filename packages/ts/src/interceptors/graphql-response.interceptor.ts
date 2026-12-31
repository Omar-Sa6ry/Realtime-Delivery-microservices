import { Injectable, NestInterceptor, ExecutionContext, CallHandler } from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { ResponseFormatter } from '../interceptors/response-formatter';

@Injectable()
export class GraphQLResponseInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const isGraphQL = context.getType<any>() === 'graphql';

    return next.handle().pipe(
      map((data) => {
        if (!isGraphQL) return data;

        if (data && data.statusCode !== undefined && data.success !== undefined) {
          if (data.timeStamp === undefined || data.timeStamp === null) {
            return { ...data, timeStamp: new Date().toISOString() };
          }
          return data;
        }

        return ResponseFormatter.formatSuccess(data);
      }),
    );
  }
}