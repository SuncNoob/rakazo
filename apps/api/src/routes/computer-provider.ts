import {
  getAccountComputerSettings,
  getComputerProviderSettings,
  listAccountCloudComputers,
  listCloudComputerChoices,
  removeCloudComputer,
  saveCloudComputer,
  updateAccountComputerSettings,
  updateComputerProviderSettings,
} from "../computer-provider-config.js";
import type { RouterContext } from "./context.js";

export function computerProviderRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  return {
    computerProvider: {
      get: authed.computerProvider.get.handler(({ context }) =>
        getComputerProviderSettings(deps, context.actor),
      ),
      update: authed.computerProvider.update.handler(({ context, input }) =>
        updateComputerProviderSettings(deps, context.actor, input),
      ),
      account: {
        get: authed.computerProvider.account.get.handler(({ context }) =>
          getAccountComputerSettings(deps, context.actor),
        ),
        update: authed.computerProvider.account.update.handler(({ context, input }) =>
          updateAccountComputerSettings(deps, context.actor, input),
        ),
      },
      cloud: {
        list: authed.computerProvider.cloud.list.handler(({ context }) =>
          listAccountCloudComputers(deps, context.actor),
        ),
        choices: authed.computerProvider.cloud.choices.handler(({ context }) =>
          listCloudComputerChoices(deps, context.actor),
        ),
        save: authed.computerProvider.cloud.save.handler(({ context, input }) =>
          saveCloudComputer(deps, context.actor, input),
        ),
        remove: authed.computerProvider.cloud.remove.handler(({ context, input }) =>
          removeCloudComputer(deps, context.actor, input.id),
        ),
      },
    },
  };
}
