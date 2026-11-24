import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { concatMap } from 'rxjs/operators';
import { CustomerDisplayService } from '../services/customer-display.service';

@Injectable()
export class CustomerDisplayInterceptor implements NestInterceptor {
  constructor(private readonly display: CustomerDisplayService) {}

  intercept(_context: ExecutionContext, next: CallHandler) {
    return next.handle().pipe(concatMap((data) => this.display.attach(data)));
  }
}
