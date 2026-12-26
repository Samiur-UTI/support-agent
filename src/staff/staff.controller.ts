import { Controller, Get, Inject, Param, Post, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { CONFIG, type Config } from '../config.js';
import { type ActionResult, RefundActions } from '../refunds/refund.actions.js';
import { AuditData } from './audit.data.js';
import { StaffErrors, StaffGuard } from './guard.js';
import {
  cookieOptions, field, NOTICE_COOKIE, readCookie, sendPage, SESSION_COOKIE, type StaffRequest, type StaffResponse,
} from './http.js';
import { type Staff, StaffLogin } from './login.js';
import { MAX_TEXT, type Notice, packNotice, policyNotice, type RefundAction, refundNotice, returnNotice, taskNotice, TOO_LONG, unpackNotice } from './notices.js';
import { auditPage, listPage, outboxPage, policiesPage, reportsPage, testCustomersPage } from './pages.js';
import { PolicyAdmin } from './policy-admin.js';
import { Returns } from './returns.js';
import { StaffData } from './staff.data.js';
import { TestCustomers } from './test-customers.js';

/**
 * The guard has checked the session, and the CSRF token of every change, before any method here runs.
 * Brand and username are always req.staff: an address or a form can name an order, but never a brand or a person.
 */
@Controller('staff')
@UseGuards(StaffGuard)
@UseFilters(StaffErrors)
export class StaffController {
  constructor(
    @Inject(StaffLogin) private readonly login: StaffLogin,
    @Inject(StaffData) private readonly data: StaffData,
    @Inject(AuditData) private readonly audit: AuditData,
    @Inject(RefundActions) private readonly refunds: RefundActions,
    @Inject(Returns) private readonly returns: Returns,
    @Inject(TestCustomers) private readonly testCustomers: TestCustomers,
    @Inject(PolicyAdmin) private readonly policies: PolicyAdmin,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  @Get()
  async list(@Req() req: StaffRequest, @Res() res: StaffResponse) {
    const staff = req.staff!;
    const [refunds, tasks, [report]] = await Promise.all([this.data.refunds(staff.brand), this.data.openTasks(staff.brand), this.data.reports(staff.brand, 1)]);
    sendPage(res, listPage(staff, refunds, tasks, this.takeNotice(req, res), report));
  }

  @Post('refunds/:orderId/approve')
  approve(@Req() req: StaffRequest, @Res() res: StaffResponse, @Param('orderId') orderId: string) {
    return this.decide(req, res, 'approve', orderId, ({ brand, username }, id) => this.refunds.approve(brand, id, username, field(req, 'photo_checked') === 'yes'));
  }

  @Post('refunds/:orderId/reject')
  reject(@Req() req: StaffRequest, @Res() res: StaffResponse, @Param('orderId') orderId: string) {
    return this.decide(req, res, 'reject', orderId, ({ brand, username }, id, text) => this.refunds.reject(brand, id, username, text));
  }

  @Post('refunds/:orderId/try-again')
  tryAgain(@Req() req: StaffRequest, @Res() res: StaffResponse, @Param('orderId') orderId: string) {
    return this.decide(req, res, 'try-again', orderId, ({ brand, username }, id) => this.refunds.tryAgain(brand, id, username, field(req, 'photo_checked') === 'yes'));
  }

  @Post('refunds/:orderId/settle')
  settle(@Req() req: StaffRequest, @Res() res: StaffResponse, @Param('orderId') orderId: string) {
    return this.decide(req, res, 'settle', orderId, ({ brand, username }, id, text) => this.refunds.settleByHand(brand, id, username, text));
  }

  @Post('tasks/:id/done')
  async done(@Req() req: StaffRequest, @Res() res: StaffResponse, @Param('id') id: string) {
    const { brand, username } = req.staff!;
    this.backToList(res, taskNotice(await this.data.finishTask(brand, id, username)));
  }

  @Post('tasks/:id/received')
  async received(@Req() req: StaffRequest, @Res() res: StaffResponse, @Param('id') id: string) {
    const { brand, username } = req.staff!;
    this.backToList(res, returnNotice('received', await this.returns.receive(brand, id, username)));
  }

  @Post('tasks/:id/refuse')
  async refuse(@Req() req: StaffRequest, @Res() res: StaffResponse, @Param('id') id: string) {
    const { brand, username } = req.staff!;
    const text = field(req, 'text');
    if (text.length > MAX_TEXT) return this.backToList(res, TOO_LONG);
    this.backToList(res, returnNotice('refuse', await this.returns.refuse(brand, id, username, text)));
  }

  @Get('outbox')
  async outbox(@Req() req: StaffRequest, @Res() res: StaffResponse) {
    sendPage(res, outboxPage(req.staff!, await this.data.outbox(req.staff!.brand)));
  }

  @Get('reports')
  async showReports(@Req() req: StaffRequest, @Res() res: StaffResponse) {
    sendPage(res, reportsPage(req.staff!, await this.data.reports(req.staff!.brand)));
  }

  /** The search is part of the address, and addresses end up in logs. So it takes order and event IDs, never a phone number. */
  @Get('audit')
  async showAudit(@Req() req: StaffRequest, @Res() res: StaffResponse, @Query('q') q: unknown, @Query('before') before: unknown) {
    const search = typeof q === 'string' ? q.trim() : '';
    const allowed = /^[\x21-\x7e]{0,100}$/.test(search) && !/^\+?\d{10,}$/.test(search); // the same letters as in an event ID
    const found = allowed ? await this.audit.list(req.staff!.brand, search, typeof before === 'string' ? before : '') : null;
    sendPage(res, auditPage(req.staff!, allowed ? search : '', found));
  }

  @Get('test-customers')
  async showTestCustomers(@Req() req: StaffRequest, @Res() res: StaffResponse) {
    sendPage(res, testCustomersPage(req.staff!, await this.testCustomers.latest(req.staff!.brand)));
  }

  @Post('test-customers')
  async newTestCustomer(@Req() req: StaffRequest, @Res() res: StaffResponse) {
    await this.testCustomers.create(req.staff!.brand, req.staff!.username);
    res.redirect(303, '/staff/test-customers');
  }

  @Get('policies')
  async showPolicies(@Req() req: StaffRequest, @Res() res: StaffResponse) {
    const versions = await this.policies.list(req.staff!.brand);
    sendPage(res, policiesPage(req.staff!, versions, this.takeNotice(req, res)));
  }

  @Post('policies')
  async addPolicy(@Req() req: StaffRequest, @Res() res: StaffResponse) {
    const { brand, username } = req.staff!;
    this.goTo(res, '/staff/policies', policyNotice(await this.policies.add(brand, username, field(req, 'starts_on'), field(req, 'changes'))));
  }

  @Post('logout')
  async logOut(@Req() req: StaffRequest, @Res() res: StaffResponse) {
    await this.login.logOut(readCookie(req, SESSION_COOKIE)!);
    res.clearCookie(SESSION_COOKIE, this.cookies());
    res.redirect(303, '/staff/login');
  }

  private cookies() {
    return cookieOptions(this.config.staffCookieSecure);
  }

  private async decide(
    req: StaffRequest, res: StaffResponse, action: RefundAction, fromUrl: string,
    change: (staff: Staff, orderId: string, text: string) => Promise<ActionResult>,
  ): Promise<void> {
    // The address can hold anything. What is not an order ID becomes one that no order has.
    const orderId = /^ORD-\d{1,20}$/.test(fromUrl) ? fromUrl : 'no-such-order';
    const text = field(req, 'text');
    if (text.length > MAX_TEXT) return this.backToList(res, TOO_LONG);
    this.backToList(res, refundNotice(action, orderId, await change(req.staff!, orderId, text)));
  }

  private backToList(res: StaffResponse, notice: Notice): void {
    this.goTo(res, '/staff', notice);
  }

  /** Every change ends with a redirect, so reloading the page can't send the form again. */
  private goTo(res: StaffResponse, page: '/staff' | '/staff/policies', notice: Notice): void {
    res.cookie(NOTICE_COOKIE, packNotice(notice), { ...this.cookies(), maxAge: 60_000 });
    res.redirect(303, page);
  }

  /** Shown once: reading it also removes it. */
  private takeNotice(req: StaffRequest, res: StaffResponse): Notice | null {
    res.clearCookie(NOTICE_COOKIE, this.cookies());
    return unpackNotice(readCookie(req, NOTICE_COOKIE));
  }
}
