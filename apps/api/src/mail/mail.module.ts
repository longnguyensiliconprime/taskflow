import { Global, Injectable, Logger, Module, OnModuleInit } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';
import { config } from '../common/config';
import { JobsService } from '../jobs/jobs.module';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

@Injectable()
export class MailService implements OnModuleInit {
  private readonly logger = new Logger('Mail');
  private transport: Transporter | null = null;
  /** Messages captured instead of sent when NODE_ENV=test. */
  readonly outbox: MailMessage[] = [];

  constructor(private readonly jobs: JobsService) {}

  onModuleInit() {
    this.jobs.register<MailMessage>('email', (m) => this.deliver(m), { attempts: 5, backoffMs: 5_000 });
  }

  send(message: MailMessage) {
    return this.jobs.add('email', message);
  }

  private async deliver(m: MailMessage) {
    if (config.isTest()) {
      this.outbox.push(m);
      return;
    }
    const s = config.smtp();
    this.transport ??= createTransport({
      host: s.host,
      port: s.port,
      secure: s.secure,
      auth: s.user ? { user: s.user, pass: s.pass } : undefined,
    });
    await this.transport.sendMail({ from: s.from, ...m });
    this.logger.log(`sent "${m.subject}"`);
  }
}

@Global()
@Module({ providers: [MailService], exports: [MailService] })
export class MailModule {}
