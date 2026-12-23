import { Controller, ForbiddenException, Get, Inject, Post, Req, Res, ServiceUnavailableException, UseFilters } from '@nestjs/common';
import { CONFIG, type Config } from '../config.js';
import { StaffErrors } from './guard.js';
import {
  cookieOptions, field, isForeignOrigin, readCookie, sendPage, SESSION_COOKIE, type StaffRequest, type StaffResponse,
} from './http.js';
import { SESSION_HOURS, StaffLogin } from './login.js';
import { loginPage } from './pages.js';
import { TooBusy } from './passwords.js';
import { STYLE } from './style.js';

// One text for a wrong password, an unknown username and a lock. Anything else would show which usernames exist.
const NO = 'Wrong username or password. After 5 wrong tries, an account is locked for 15 minutes.';

/** The only staff addresses that work without a session. */
@Controller('staff')
@UseFilters(StaffErrors)
export class LoginController {
  constructor(
    @Inject(StaffLogin) private readonly login: StaffLogin,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  @Get('style.css')
  style(@Res() res: StaffResponse) {
    res.type('css').send(STYLE);
  }

  @Get('login')
  form(@Res() res: StaffResponse) {
    sendPage(res, loginPage());
  }

  @Post('login')
  async logIn(@Req() req: StaffRequest, @Res() res: StaffResponse) {
    // There is no session yet, so there is no CSRF token. This check stops another site from logging staff in.
    if (isForeignOrigin(req)) throw new ForbiddenException('This form came from another site.');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const password = typeof body.password === 'string' ? body.password : ''; // not trimmed: a space can be part of it
    const token = await this.login
      .logIn(field(req, 'username').toLowerCase(), password, readCookie(req, SESSION_COOKIE))
      .catch((e: Error) => { throw e instanceof TooBusy ? new ServiceUnavailableException('Too many logins at once. Try again in a minute.') : e; });
    if (!token) return sendPage(res, loginPage(NO), 401);
    res.cookie(SESSION_COOKIE, token, { ...cookieOptions(this.config.staffCookieSecure), maxAge: SESSION_HOURS * 3_600_000 });
    res.redirect(303, '/staff');
  }
}
