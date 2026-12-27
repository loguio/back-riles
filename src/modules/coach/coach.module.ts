import { Module } from "@nestjs/common";
import { CoachService } from "./coach.service";
import { CoachController } from "./coach.controller";
import { WorkoutsModule } from "../workouts/workouts.module";

@Module({
  imports: [WorkoutsModule],
  controllers: [CoachController],
  providers: [CoachService],
  exports: [CoachService],
})
export class CoachModule {}
