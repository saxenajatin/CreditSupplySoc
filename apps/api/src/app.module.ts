import { DynamicModule, Global, MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ZodValidationPipe } from 'nestjs-zod';
import { ENV, Env } from './config/env';
import { PrismaService } from './prisma/prisma.service';
import { AllExceptionsFilter } from './common/http-exception.filter';
import { SerializeInterceptor } from './common/serialize';
import { IdempotencyInterceptor } from './common/idempotency.interceptor';
import { AuthGuard } from './common/auth.guard';
import { ContextMiddleware } from './common/context.middleware';
import { AccessService } from './modules/rbac/access.service';
import { AuditService } from './modules/audit/audit.service';
import { AuditInterceptor } from './modules/audit/audit.interceptor';
import { SettingsService } from './modules/settings/settings.service';
import { SocietyClock } from './modules/society/society-clock.service';
import { SocietyService } from './modules/society/society.service';
import { SocietyController } from './modules/society/society.controller';
import { AuthService } from './modules/auth/auth.service';
import { AuthController } from './modules/auth/auth.controller';
import { UsersService } from './modules/users/users.service';
import { UsersController } from './modules/users/users.controller';
import { ApprovalsService } from './modules/approvals/approvals.service';
import { ApprovalsController } from './modules/approvals/approvals.controller';
import { PostingService } from './modules/accounting/posting.service';
import { AccountingService } from './modules/accounting/accounting.service';
import { AccountingController } from './modules/accounting/accounting.controller';
import { StorageService } from './modules/files/storage.service';
import { FieldCrypto } from './modules/files/crypto.service';
import { FilesController } from './modules/files/files.controller';
import { PdfService } from './modules/documents/pdf.service';
import { DocumentsService } from './modules/documents/documents.service';
import { QueueService } from './modules/jobs/queue.service';
import { HealthController } from './modules/health/health.controller';
import { DashboardController } from './modules/dashboard/dashboard.controller';
import { MembersService } from './modules/members/members.service';
import { MembersController } from './modules/members/members.controller';

@Global()
@Module({})
class CoreModule {
  static forRoot(env: Env): DynamicModule {
    const services = [
      PrismaService, AccessService, AuditService, SettingsService, SocietyClock, AuthService, ApprovalsService,
      PostingService, StorageService, FieldCrypto, PdfService, DocumentsService, QueueService,
    ];
    return {
      module: CoreModule,
      imports: [
        JwtModule.register({ secret: env.JWT_ACCESS_SECRET, signOptions: { algorithm: 'HS256' }, verifyOptions: { algorithms: ['HS256'] } }),
      ],
      providers: [{ provide: ENV, useValue: env }, ...services],
      exports: [ENV, JwtModule, ...services],
    };
  }
}

@Module({})
export class AppModule implements NestModule {
  static forRoot(env: Env): DynamicModule {
    return {
      module: AppModule,
      imports: [
        CoreModule.forRoot(env),
        ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: env.NODE_ENV === 'test' ? 10_000 : 300 }]),
      ],
      controllers: [
        HealthController, AuthController, SocietyController, UsersController, ApprovalsController, AccountingController,
        FilesController, MembersController, DashboardController,
      ],
      providers: [
        SocietyService, UsersService, AccountingService, MembersService,
        { provide: APP_PIPE, useClass: ZodValidationPipe },
        { provide: APP_FILTER, useClass: AllExceptionsFilter },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_INTERCEPTOR, useClass: SerializeInterceptor },
        { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
        { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
      ],
    };
  }

  configure(consumer: MiddlewareConsumer) {
    consumer.apply(ContextMiddleware).forRoutes('*');
  }
}
