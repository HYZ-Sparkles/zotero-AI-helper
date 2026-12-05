import notifier from "./lifecycle/notifier";
import readerSection from "./lifecycle/readerSection";
import selectionEntry from "./lifecycle/selectionEntry";
import prefsPane from "./prefs/pane";

export interface Module {
  id: string;
  register(): void | Promise<void>;
  unregister(): void;
}

/** 有序注册表：register 按顺序执行，shutdown 按反序执行。 */
const modules: Module[] = [prefsPane, selectionEntry, notifier, readerSection];

export async function registerModules(): Promise<void> {
  for (const module of modules) {
    await module.register();
  }
}

export function unregisterModules(): void {
  for (const module of [...modules].reverse()) {
    module.unregister();
  }
}
