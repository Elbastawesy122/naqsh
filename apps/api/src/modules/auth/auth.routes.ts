// F3 endpoints (catalog module "auth", owner F3). Access rules (public, pre-MFA, signed in) come
// from the F1 catalog through the core registry; handlers only do the work.
import type { z } from 'zod';
import {
  type AcceptInvitationRequest,
  type EmailOtpVerifyRequest,
  type ForgotPasswordRequest,
  LoginResponse,
  type LoginRequest,
  MeResponse,
  type ReauthRequest,
  type ResetPasswordRequest,
  SignupOptionsResponse,
  type SignupRequest,
  SignupResponse,
  type TotpEnrollConfirmRequest,
  TotpEnrollResponse,
  type TotpVerifyRequest,
  UniformAcceptedResponse,
} from '@naqsh/contracts';
import type { Response } from 'express';

import {
  AppError,
  type AuthSession,
  type HandlerArgs,
  type RouteImplementation,
  SESSION_COOKIE,
} from '../../core/index.js';
import {
  acceptInvitation,
  type AuthServiceDeps,
  confirmTotpEnrollment,
  demoSignup,
  demoSignupRoles,
  describeSession,
  forgotPassword,
  type IssuedSession,
  login,
  logout,
  reauthenticate,
  recoverMfa,
  requestEmailOtp,
  resetPassword,
  startTotpEnrollment,
  verifyLoginEmailOtp,
  verifyLoginTotp,
} from './auth.service.js';

/** §14.4: HttpOnly, Secure, SameSite=Lax, Path=/, no Domain (first-party on the Vercel origin). */
const COOKIE_OPTIONS = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' } as const;

const setSessionCookie = (res: Response, session: IssuedSession) => {
  res.cookie(SESSION_COOKIE, session.token, COOKIE_OPTIONS);
};

const clearSessionCookie = (res: Response) => {
  res.clearCookie(SESSION_COOKIE, COOKIE_OPTIONS);
};

const noStore = (res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
};

const requireSession = ({ session }: HandlerArgs): AuthSession => {
  if (!session) throw new AppError('UNAUTHENTICATED');
  return session;
};

/** Pre-MFA steps only make sense before MFA completes. */
const requirePreMfa = (args: HandlerArgs): AuthSession => {
  const session = requireSession(args);
  if (session.mfaVerified) throw new AppError('STATE_CONFLICT');
  return session;
};

type Body<S extends z.ZodType> = z.output<S>;

export const createAuthRoutes = (deps: AuthServiceDeps): readonly RouteImplementation[] => {
  const sendMe = async (args: HandlerArgs, issued: IssuedSession, userId: string) => {
    setSessionCookie(args.res, issued);
    noStore(args.res);
    const me = await describeSession(
      deps,
      { sessionId: issued.sessionId, userId, expiresAt: issued.expiresAt, lastReauthAt: args.now },
      args.now,
    );
    args.res.json(MeResponse.parse(me));
  };

  return [
    {
      method: 'GET',
      path: '/api/auth/signup',
      handler: (args) => {
        noStore(args.res);
        args.res.json(
          SignupOptionsResponse.parse({
            enabled: deps.config.DEMO_OPEN_SIGNUP,
            roles: deps.config.DEMO_OPEN_SIGNUP ? demoSignupRoles(deps.config) : [],
          }),
        );
        return Promise.resolve();
      },
    },
    {
      method: 'POST',
      path: '/api/auth/signup',
      handler: async (args) => {
        const body = args.body as Body<typeof SignupRequest>;
        const created = await demoSignup(
          deps,
          { ...body, client: args.context.clientIp },
          args.context.correlationId,
          args.now,
        );
        noStore(args.res);
        args.res.status(201).json(SignupResponse.parse(created));
      },
    },
    {
      method: 'POST',
      path: '/api/auth/login',
      handler: async (args) => {
        const body = args.body as Body<typeof LoginRequest>;
        const { session, totpEnrolled } = await login(
          deps,
          { email: body.email, password: body.password, client: args.context.clientIp },
          args.now,
        );
        setSessionCookie(args.res, session);
        noStore(args.res);
        args.res.json(
          LoginResponse.parse({
            mfaRequired: true,
            methods: totpEnrolled ? ['TOTP', 'EMAIL_OTP'] : ['TOTP'],
            totpEnrolled,
          }),
        );
      },
    },
    {
      method: 'POST',
      path: '/api/auth/mfa/totp/verify',
      handler: async (args) => {
        const session = requirePreMfa(args);
        const body = args.body as Body<typeof TotpVerifyRequest>;
        const issued = await verifyLoginTotp(
          deps,
          session,
          body.code,
          args.context.clientIp,
          args.now,
        );
        await sendMe(args, issued, session.userId);
      },
    },
    {
      method: 'POST',
      path: '/api/auth/mfa/email-otp/request',
      handler: async (args) => {
        const session = requirePreMfa(args);
        await requestEmailOtp(deps, session, args.context.clientIp, args.now);
        args.res.json(UniformAcceptedResponse.parse({ accepted: true }));
      },
    },
    {
      method: 'POST',
      path: '/api/auth/mfa/email-otp/verify',
      handler: async (args) => {
        const session = requirePreMfa(args);
        const body = args.body as Body<typeof EmailOtpVerifyRequest>;
        const issued = await verifyLoginEmailOtp(
          deps,
          session,
          body.code,
          args.context.clientIp,
          args.now,
        );
        await sendMe(args, issued, session.userId);
      },
    },
    {
      method: 'POST',
      path: '/api/auth/mfa/totp/enroll',
      handler: async (args) => {
        const session = requirePreMfa(args);
        noStore(args.res);
        args.res.json(TotpEnrollResponse.parse(await startTotpEnrollment(deps, session)));
      },
    },
    {
      method: 'POST',
      path: '/api/auth/mfa/totp/enroll/confirm',
      handler: async (args) => {
        const session = requirePreMfa(args);
        const body = args.body as Body<typeof TotpEnrollConfirmRequest>;
        const issued = await confirmTotpEnrollment(
          deps,
          session,
          body.code,
          args.context.clientIp,
          args.context.correlationId,
          args.now,
        );
        await sendMe(args, issued, session.userId);
      },
    },
    {
      method: 'POST',
      path: '/api/auth/mfa/recovery',
      handler: async (args) => {
        const session = requirePreMfa(args);
        const body = args.body as Body<typeof EmailOtpVerifyRequest>;
        noStore(args.res);
        const result = await recoverMfa(
          deps,
          session,
          body.code,
          args.context.clientIp,
          args.context.correlationId,
          args.now,
        );
        args.res.json(TotpEnrollResponse.parse(result));
      },
    },
    {
      method: 'POST',
      path: '/api/auth/reauth',
      handler: async (args) => {
        const session = requireSession(args);
        const body = args.body as Body<typeof ReauthRequest>;
        await reauthenticate(deps, session, body.code, args.context.clientIp, args.now);
        args.res.status(204).end();
      },
    },
    {
      method: 'GET',
      path: '/api/auth/me',
      handler: async (args) => {
        const session = requireSession(args);
        noStore(args.res);
        // The reader returns the session as it was before this request's activity refresh.
        const me = await describeSession(deps, session, args.now);
        args.res.json(MeResponse.parse(me));
      },
    },
    {
      method: 'POST',
      path: '/api/auth/logout',
      handler: async (args) => {
        await logout(deps, requireSession(args), args.now);
        clearSessionCookie(args.res);
        args.res.status(204).end();
      },
    },
    {
      method: 'POST',
      path: '/api/auth/invitations/accept',
      handler: async (args) => {
        const body = args.body as Body<typeof AcceptInvitationRequest>;
        await acceptInvitation(
          deps,
          { token: body.token, password: body.password, client: args.context.clientIp },
          args.context.correlationId,
          args.now,
        );
        args.res.status(204).end();
      },
    },
    {
      method: 'POST',
      path: '/api/auth/password/forgot',
      handler: async (args) => {
        const body = args.body as Body<typeof ForgotPasswordRequest>;
        await forgotPassword(deps, { email: body.email, client: args.context.clientIp }, args.now);
        args.res.json(UniformAcceptedResponse.parse({ accepted: true }));
      },
    },
    {
      method: 'POST',
      path: '/api/auth/password/reset',
      handler: async (args) => {
        const body = args.body as Body<typeof ResetPasswordRequest>;
        await resetPassword(
          deps,
          { token: body.token, password: body.password, client: args.context.clientIp },
          args.context.correlationId,
          args.now,
        );
        args.res.status(204).end();
      },
    },
  ];
};
