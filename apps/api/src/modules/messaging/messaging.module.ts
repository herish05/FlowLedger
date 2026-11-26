import { Global, Logger, Module } from '@nestjs/common';
import { createMessagingProvider } from '@flowledger/messaging';
import { APP_CONFIG, type AppConfig } from '../../common/config';

export const MESSAGING_PROVIDER = Symbol('MESSAGING_PROVIDER');

@Global()
@Module({
  providers: [
    {
      provide: MESSAGING_PROVIDER,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => {
        const logger = new Logger('Messaging');
        // The mock provider logs message bodies (including OTPs) for local testing only.
        return createMessagingProvider(config.MESSAGING_PROVIDER, config.NODE_ENV === 'development' ? (l) => logger.log(l) : undefined);
      },
    },
  ],
  exports: [MESSAGING_PROVIDER],
})
export class MessagingModule {}
