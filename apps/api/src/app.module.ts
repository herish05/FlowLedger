import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { AccessGuard } from './common/access.guard';
import { AuditService } from './common/audit';
import { APP_CONFIG, type AppConfig } from './common/config';
import { DbService } from './common/db';
import { AllExceptionsFilter } from './common/errors';
import { IdempotencyService } from './common/idempotency';
import { JournalService, ReferenceService } from './common/journal';
import { AcknowledgementsController, PublicAckController } from './modules/acknowledgements/acknowledgements.controller';
import { AcknowledgementsService } from './modules/acknowledgements/acknowledgements.service';
import { AuthController } from './modules/auth/auth.controller';
import { AuthService } from './modules/auth/auth.service';
import { CustomersController } from './modules/customers/customers.controller';
import { CustomersService } from './modules/customers/customers.service';
import { DashboardController } from './modules/dashboard/dashboard.controller';
import { DashboardService } from './modules/dashboard/dashboard.service';
import { DisputesController } from './modules/disputes/disputes.controller';
import { DisputesService } from './modules/disputes/disputes.service';
import { MessagingModule } from './modules/messaging/messaging.module';
import { SystemController } from './modules/openapi/system.controller';
import { OrgsController } from './modules/orgs/orgs.controller';
import { OrgsService } from './modules/orgs/orgs.service';
import { PaymentsController } from './modules/payments/payments.controller';
import { PaymentsService } from './modules/payments/payments.service';
import { PromisesController } from './modules/promises/promises.controller';
import { PromisesService } from './modules/promises/promises.service';
import { LedgerService } from './modules/udhaar/ledger.service';
import { UdhaarController } from './modules/udhaar/udhaar.controller';
import { UdhaarService } from './modules/udhaar/udhaar.service';
import { CashflowController } from './modules/cashflow/cashflow.controller';
import { CashflowService } from './modules/cashflow/cashflow.service';
import { ExpensesController } from './modules/expenses/expenses.controller';
import { ExpensesService } from './modules/expenses/expenses.service';
import { PayablesController } from './modules/payables/payables.controller';
import { PayablesService } from './modules/payables/payables.service';
import { SuppliersController } from './modules/suppliers/suppliers.controller';
import { SuppliersService } from './modules/suppliers/suppliers.service';
import { MessagingWebhookController, RemindersController } from './modules/reminders/reminders.controller';
import { RemindersService } from './modules/reminders/reminders.service';
import { PublicStatementsController, StatementsController } from './modules/statements/statements.controller';
import { StatementsService } from './modules/statements/statements.service';
import { VoiceController } from './modules/voice/voice.controller';
import { VoiceService } from './modules/voice/voice.service';
import { createSpeechProvider, SPEECH_PROVIDER } from './modules/voice/speech';
import { SalesController } from './modules/sales/sales.controller';
import { SecurityService } from './modules/auth/security.service';
import { AssistantController } from './modules/assistant/assistant.controller';
import { PortalController } from './modules/portal/portal.controller';
import { OnlinePaymentsController } from './modules/online-payments/online-payments.controller';
import { OnlinePaymentsService } from './modules/online-payments/online-payments.service';
import { MockGateway, PAYMENT_GATEWAY } from './modules/online-payments/gateway';
import { createHash } from 'node:crypto';
import { DataController } from './modules/data/data.controller';
import { DataService } from './modules/data/data.service';
import { PortalTrustController, PublicTrustController, TrustController } from './modules/trust/trust.controller';
import { TrustService } from './modules/trust/trust.service';
import { AttachmentsController } from './modules/attachments/attachments.controller';
import { AttachmentsService, FILE_STORE, MALWARE_SCANNER } from './modules/attachments/attachments.service';
import { ClamAvScanner, LocalFileStore, NoScanner } from './modules/attachments/files';
import { AnthropicBillExtractor, BILL_EXTRACTOR, BillExtractorHolder } from './modules/attachments/extract';
import { AdminController, OrgPlatformController } from './modules/admin/admin.controller';
import { PlatformAdminGuard } from './modules/admin/admin.guard';
import { AdminService, OrgPlatformService } from './modules/admin/admin.service';
import { PortalService } from './modules/portal/portal.service';
import { AssistantService } from './modules/assistant/assistant.service';
import { AssistantTools } from './modules/assistant/assistant.tools';
import { AnthropicAssistantLlm, ASSISTANT_LLM, AssistantLlmHolder } from './modules/assistant/llm';
import { SalesService } from './modules/sales/sales.service';
import { ReportsController } from './modules/reports/reports.controller';
import { ReportsService } from './modules/reports/reports.service';

/** Every HTTP controller. Also used by the OpenAPI coverage test. */
export const CONTROLLERS = [
  AuthController,
  OrgsController,
  DashboardController,
  CustomersController,
  UdhaarController,
  AcknowledgementsController,
  PublicAckController,
  PaymentsController,
  DisputesController,
  PromisesController,
  SuppliersController,
  PayablesController,
  ExpensesController,
  CashflowController,
  RemindersController,
  MessagingWebhookController,
  StatementsController,
  PublicStatementsController,
  VoiceController,
  SalesController,
  ReportsController,
  AssistantController,
  PortalController,
  OnlinePaymentsController,
  DataController,
  TrustController,
  PortalTrustController,
  PublicTrustController,
  AttachmentsController,
  AdminController,
  OrgPlatformController,
  SystemController,
];

@Module({})
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      global: true,
      imports: [
        LoggerModule.forRoot({
          pinoHttp: {
            level: config.NODE_ENV === 'test' ? 'silent' : 'info',
            // Never log credentials, cookies or acknowledgement tokens.
            redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]', 'req.headers["x-flowledger-signature"]'],
            serializers: {
              req: (req: { method: string; url: string; id: unknown }) => ({
                id: req.id,
                method: req.method,
                url: req.url.replace(/\/public\/(ack|statements)\/[^/?]+/, '/public/$1/[token]'),
              }),
            },
          },
        }),
        ThrottlerModule.forRoot({
          throttlers: [{ ttl: 60_000, limit: 300 }],
          skipIf: () => config.RATE_LIMIT_DISABLED,
        }),
        MessagingModule,
      ],
      controllers: CONTROLLERS,
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: APP_FILTER, useClass: AllExceptionsFilter },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: AccessGuard },
        DbService,
        AuditService,
        JournalService,
        ReferenceService,
        IdempotencyService,
        AuthService,
        SecurityService,
        LedgerService,
        OrgsService,
        DashboardService,
        CustomersService,
        UdhaarService,
        AcknowledgementsService,
        PaymentsService,
        DisputesService,
        PromisesService,
        SuppliersService,
        PayablesService,
        ExpensesService,
        CashflowService,
        RemindersService,
        StatementsService,
        VoiceService,
        SalesService,
        ReportsService,
        AssistantTools,
        AssistantService,
        PortalService,
        OnlinePaymentsService,
        {
          provide: PAYMENT_GATEWAY,
          useValue:
            config.PAYMENT_PROVIDER === 'mock'
              ? new MockGateway(config.PAYMENT_WEBHOOK_SECRET ?? createHash('sha256').update(`payments:${config.JWT_ACCESS_SECRET}`).digest('hex'), config.PUBLIC_APP_URL)
              : null,
        },
        DataService,
        TrustService,
        AttachmentsService,
        { provide: BILL_EXTRACTOR, useValue: new BillExtractorHolder(config.OCR_PROVIDER === 'anthropic' ? new AnthropicBillExtractor(config.OCR_MODEL) : null) },
        { provide: FILE_STORE, useValue: new LocalFileStore(config.STORAGE_DIR) },
        { provide: MALWARE_SCANNER, useValue: config.MALWARE_SCANNER === 'clamav' ? new ClamAvScanner(config.CLAMAV_HOST, config.CLAMAV_PORT) : new NoScanner() },
        AdminService,
        OrgPlatformService,
        PlatformAdminGuard,
        {
          provide: ASSISTANT_LLM,
          useValue: new AssistantLlmHolder(config.ASSISTANT_PROVIDER === 'anthropic' ? new AnthropicAssistantLlm(config.ASSISTANT_MODEL) : null),
        },
        { provide: SPEECH_PROVIDER, useValue: createSpeechProvider(config.SPEECH_PROVIDER) },
      ],
      exports: [APP_CONFIG],
    };
  }
}
