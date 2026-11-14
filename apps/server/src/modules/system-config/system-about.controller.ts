import { Controller, Get } from '@nestjs/common';
import { SystemAboutService } from './system-about.service';

/**
 * 「关于系统」只读接口：任意已登录账号均可访问，不要求菜单权限。
 * 只读查询不记录操作日志，返回字段由 SystemAboutService 统一脱敏。
 */
@Controller('system/about')
export class SystemAboutController {
  constructor(private readonly service: SystemAboutService) {}

  @Get()
  getAbout() {
    return this.service.getAbout();
  }
}
