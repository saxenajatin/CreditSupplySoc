import { Injectable } from '@nestjs/common';
import { todayIn } from '@cssl/database';
import { PrismaService } from '../../prisma/prisma.service';

/** Business "today" in the society's timezone (rules §4). */
@Injectable()
export class SocietyClock {
  private tz: string | null = null;
  constructor(private readonly prisma: PrismaService) {}

  async timezone(): Promise<string> {
    if (!this.tz) {
      const s = await this.prisma.society.findFirst({ select: { timezone: true } });
      this.tz = s?.timezone ?? 'Asia/Kolkata';
    }
    return this.tz;
  }

  invalidate() {
    this.tz = null;
  }

  async today(): Promise<string> {
    return todayIn(await this.timezone());
  }
}
