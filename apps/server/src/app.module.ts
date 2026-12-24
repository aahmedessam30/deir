import { Module, type DynamicModule } from '@nestjs/common';
import { Database } from '@deir/core';
import { HealthController } from './modules/health/health.controller.js';
import { SettingsController } from './modules/settings/settings.controller.js';
import { UpdatesController } from './modules/updates/updates.controller.js';
import { StaffingController } from './modules/staffing/staffing.controller.js';
import { AgentsController } from './modules/agents/agents.controller.js';
import { OrganizationsController } from './modules/organizations/organizations.controller.js';
import { ProjectSetupController } from './modules/project-setup/project-setup.controller.js';
import { ProjectsController } from './modules/projects/projects.controller.js';
import { FeaturesController } from './modules/features/features.controller.js';
import { ApprovalsController } from './modules/approvals/approvals.controller.js';
import { BudgetController } from './modules/budget/budget.controller.js';
import { SkillsController } from './modules/skills/skills.controller.js';
import { OfficeController } from './modules/office/office.controller.js';
import { CommunicationsController } from './modules/communications/communications.controller.js';
import { AccountController } from './modules/auth/account.controller.js';
import { AuthController } from './modules/auth/auth.controller.js';
import { AuthState } from './modules/auth/auth-state.js';
import { InvitesController } from './modules/members/invites.controller.js';
import { MembersController } from './modules/members/members.controller.js';
import { EventsController } from './modules/events/events.controller.js';
import { DevicesController } from './modules/devices/devices.controller.js';
import { SearchController } from './modules/search/search.controller.js';
import { ServerLinkController } from './modules/devices/server-link.controller.js';
import { ShareController } from './modules/share/share.controller.js';
import { PushController } from './modules/push/push.controller.js';
import { PresenceController } from './modules/presence/presence.controller.js';
import { SyncController } from './modules/sync/sync.controller.js';
import { SERVER_OPTIONS, type ServerOptions } from './server-options.js';

@Module({})
export class AppModule {
  /** The app for one run: its options and its open database. */
  static forRoot(options: ServerOptions, db: Database): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, SettingsController, StaffingController, UpdatesController, AgentsController, OrganizationsController, ProjectSetupController, ProjectsController, FeaturesController, ApprovalsController, BudgetController, SkillsController, OfficeController, CommunicationsController, AuthController, AccountController, MembersController, InvitesController, DevicesController, ServerLinkController, SyncController, SearchController, EventsController, PushController, PresenceController, ShareController],
      providers: [
        { provide: SERVER_OPTIONS, useValue: options },
        { provide: Database, useValue: db },
        { provide: AuthState, useValue: new AuthState(options.setupToken, options.loginLimit) },
      ],
    };
  }
}
