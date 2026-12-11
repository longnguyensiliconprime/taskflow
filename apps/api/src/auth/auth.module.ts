import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { jwtSecret } from './jwt-secret';
import { JwtStrategy } from './jwt.strategy';
import { MeController } from './me.controller';

@Module({
  imports: [
    PassportModule,
    // Async so the secret is read after ConfigModule has loaded .env.
    JwtModule.registerAsync({ useFactory: () => ({ secret: jwtSecret(), signOptions: { expiresIn: '15m' } }) }),
  ],
  providers: [AuthService, JwtStrategy],
  controllers: [AuthController, MeController],
  exports: [JwtModule],
})
export class AuthModule {}
