import {
  type ArgumentsHost, type CanActivate, Catch, type ExceptionFilter, type ExecutionContext, ForbiddenException, HttpException,
  Inject, Injectable, UnauthorizedException,
} from '@nestjs/common';
import { field, isForeignOrigin, readCookie, sameSecret, sendPage, SESSION_COOKIE, type StaffRequest, type StaffResponse } from './http.js';
import { StaffLogin } from './login.js';
import { errorPage } from './pages.js';

/** Stands in front of every staff page except the login. No session: no page. No CSRF token: no change. */
@Injectable()
export class StaffGuard implements CanActivate {
  constructor(@Inject(StaffLogin) private readonly login: StaffLogin) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<StaffRequest>();
    const staff = await this.login.find(readCookie(req, SESSION_COOKIE));
    if (!staff) throw new UnauthorizedException();
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (isForeignOrigin(req) || !sameSecret(field(req, 'csrf'), staff.csrfToken)) {
        throw new ForbiddenException('This form is not valid any more. Go back to the list and try again.');
      }
    }
    req.staff = staff;
    return true;
  }
}

/** People see a page, not JSON. No session: back to the login. */
@Catch()
export class StaffErrors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<StaffResponse>();
    if (error instanceof UnauthorizedException) return res.redirect(303, '/staff/login');
    if (error instanceof HttpException) return sendPage(res, errorPage(error.message), error.getStatus());
    // Only the message: the error's other fields can hold a customer's data.
    console.error(`Staff page: ${(error as Error).message}`);
    return sendPage(res, errorPage('Something went wrong on our side. Open the list and check it before you try again.'), 500);
  }
}
