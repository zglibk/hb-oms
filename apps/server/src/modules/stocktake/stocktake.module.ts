import { Module } from '@nestjs/common';
import { DullStockModule } from '../dull-stock/dull-stock.module';
import { FinishedStockModule } from '../finished-stock/finished-stock.module';
import { PartStockModule } from '../part-stock/part-stock.module';
import { SystemConfigModule } from '../system-config/system-config.module';
import { StocktakeController } from './stocktake.controller';
import { StocktakeExcelService } from './stocktake-excel.service';
import { StocktakeStockService } from './stocktake-stock.service';
import { StocktakeService } from './stocktake.service';

@Module({
  imports: [FinishedStockModule, DullStockModule, PartStockModule, SystemConfigModule],
  controllers: [StocktakeController],
  providers: [StocktakeService, StocktakeStockService, StocktakeExcelService],
})
export class StocktakeModule {}
