/* DTO classes and guards are runtime imports required by Nest metadata. */
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { Body, Controller, Get, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';

import {
  ApiAuthGuard,
  RequiredPasswordAuthGuard,
  type AuthenticatedRequest,
  type RequiredPasswordRequest,
} from '../common/auth';
import {
  ChangeRequiredPasswordDto,
  RefreshTokenDto,
  RequestPasswordResetDto,
  ResetPasswordDto,
  SignInDto,
} from './auth.dto';
import { AuthThrottle, AuthThrottleGuard } from './auth-throttle';
import { clientContext } from './client-context';
import { PasswordResetService } from './password-reset.service';
import { SessionService } from './session.service';

@ApiTags('Authentication')
@ApiBearerAuth()
@Controller('auth')
export class AuthController {
  constructor(
    private readonly sessions: SessionService,
    private readonly passwordReset: PasswordResetService,
  ) {}

  /**
   * Who the bearer token belongs to.
   *
   * The mobile app calls this on every launch to decide whether the signed-in
   * account may use it at all. It was only ever served by
   * VerticalSliceController, which app.module.ts registers *exclusively outside
   * production* alongside the mock providers — so the moment the backend ran
   * with NODE_ENV=production the route vanished and the app failed at startup
   * with "Cannot GET /api/v1/auth/me". Nothing about identity belongs in a
   * controller named "mock vertical slice"; it lives here now and exists in
   * every environment.
   *
   * The response is the resolved principal rather than the token's claims:
   * `roles` and `permissions` come from the database at request time, so an
   * account deactivated or re-roled mid-session is reflected without waiting
   * for the token to expire.
   */
  @Get('me')
  @UseGuards(ApiAuthGuard)
  me(@Req() request: AuthenticatedRequest) {
    const { id, authUserId, organizationId, displayName, roles, permissions, mustChangePassword } =
      request.user;
    return { id, authUserId, organizationId, displayName, roles, permissions, mustChangePassword };
  }

  /**
   * Sign in.
   *
   * New in the move off Supabase — both clients used to authenticate directly
   * against Supabase and the backend only verified the result.
   *
   * Unauthenticated by definition, and every failure returns the same 401
   * whether the address is unknown, the password is wrong, or the profile has
   * been deactivated.
   *
   * Counted by `AuthThrottleGuard`, as are the two reset routes below.
   */
  @Post('login')
  @HttpCode(200)
  @AuthThrottle('login')
  @UseGuards(AuthThrottleGuard)
  signIn(@Req() request: Request, @Body() body: SignInDto) {
    return this.sessions.signIn(body.email, body.password, {
      ...clientContext(request),
      takeOverExistingSession: body.takeOverExistingSession === true,
      deviceId: body.deviceId,
      client: body.client,
    });
  }

  /**
   * Exchange a refresh token for a new pair.
   *
   * The presented token is retired in the same transaction, so a token that
   * arrives already retired is a replay and ends every session for the account.
   */
  @Post('refresh')
  @HttpCode(200)
  refresh(@Req() request: Request, @Body() body: RefreshTokenDto) {
    return this.sessions.refresh(body.refreshToken, { ...clientContext(request), client: body.client });
  }

  /**
   * Sign out.
   *
   * 204 whether or not the token existed: this is not a place to confirm to an
   * anonymous caller that a token was real. Takes the refresh token rather than
   * the access token because the refresh token is the thing with a lifetime
   * worth ending — an access token expires on its own within the hour.
   *
   * A session that came from the TR Staff Portal answers 200 with where to go
   * next, the portal's dashboard; every other one still answers 204 and
   * nothing more, which is all the phone has ever expected.
   */
  @Post('logout')
  @HttpCode(204)
  async signOut(@Body() body: RefreshTokenDto, @Res({ passthrough: true }) response: Response) {
    const { signedOutUrl } = await this.sessions.signOut(body.refreshToken);
    if (!signedOutUrl) return;
    response.status(200);
    return { signedOutUrl };
  }

  /**
   * Deliberately unauthenticated, and deliberately always 204: whether the
   * address belongs to an account is not something an anonymous caller may
   * learn from the response.
   */
  @Post('request-password-reset')
  @HttpCode(204)
  @AuthThrottle('reset-request')
  @UseGuards(AuthThrottleGuard)
  async requestPasswordReset(@Body() body: RequestPasswordResetDto) {
    // Routed inside the service: which credential store holds the password and
    // which system mints the link must be the same answer.
    await this.passwordReset.request(body.email.trim().toLowerCase());
  }

  /**
   * Redeem a reset link.
   *
   * Unauthenticated, because the token is the credential — but unlike the
   * Supabase flow it replaces, redeeming it grants a password change and not a
   * session. Whoever resets still has to sign in afterwards.
   */
  @Post('reset-password')
  @HttpCode(204)
  @AuthThrottle('reset-redeem')
  @UseGuards(AuthThrottleGuard)
  async resetPassword(@Body() body: ResetPasswordDto) {
    await this.passwordReset.reset(body.token, body.password);
  }

  @Post('change-required-password')
  @HttpCode(204)
  @UseGuards(RequiredPasswordAuthGuard)
  async changeRequiredPassword(
    @Req() request: RequiredPasswordRequest,
    @Body() body: ChangeRequiredPasswordDto,
  ) {
    await this.passwordReset.changeRequiredPassword(request.auth.authUserId, body.password);
  }
}
