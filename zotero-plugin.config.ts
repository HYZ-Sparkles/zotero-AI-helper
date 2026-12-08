import { defineConfig } from "zotero-plugin-scaffold";
import pkg from "./package.json";
import {
  RESTART_PHASE_B,
  RESTART_PHASE_ENV,
} from "./scripts/restartHandoff.mjs";
import { restoreTesterState } from "./scripts/restartPhase.mjs";

// `npm run test:e2e` 分两次 spawn `npm test`：阶段 A 跑现有套件并写阶段文件，
// 阶段 B 只跑重启用例，profile 与数据目录来自阶段 A 的快照。见 docs/agents/testing.md。
const e2ePhase = process.env[RESTART_PHASE_ENV];
const restartPhase = e2ePhase === RESTART_PHASE_B;

export default defineConfig({
  source: ["src", "addon"],
  dist: ".scaffold/build",
  name: pkg.config.addonName,
  id: pkg.config.addonID,
  namespace: pkg.config.addonRef,
  updateURL: `https://github.com/{{owner}}/{{repo}}/releases/download/release/${
    pkg.version.includes("-") ? "update-beta.json" : "update.json"
  }`,
  xpiDownloadLink:
    "https://github.com/{{owner}}/{{repo}}/releases/download/v{{version}}/{{xpiName}}.xpi",

  build: {
    assets: ["addon/**/*.*"],
    define: {
      ...pkg.config,
      author: pkg.author,
      description: pkg.description,
      homepage: pkg.homepage,
      buildVersion: pkg.version,
      buildTime: "{{buildTime}}",
    },
    prefs: {
      prefix: pkg.config.prefsPrefix,
    },
    esbuildOptions: [
      {
        entryPoints: ["src/index.ts"],
        define: {
          __env__: `"${process.env.NODE_ENV}"`,
        },
        bundle: true,
        target: "firefox115",
        outfile: `.scaffold/build/addon/content/scripts/${pkg.config.addonRef}.js`,
      },
    ],
  },

  server: {
    debugOutputFile: true,
    logLevel: "trace",
    devtools: false,
  },

  test: {
    entries: restartPhase ? ["test/e2e-restart"] : ["test/e2e"],
    waitForPlugin: `() => Zotero.${pkg.config.addonInstance}.data.initialized`,
    watch: false,
    headless: false,
    hooks: {
      // scaffold 先 emptyDir 三个目录，再调这个 hook，最后才构建与启动 Zotero。
      "test:init": () => {
        if (restartPhase) {
          restoreTesterState();
        }
      },
    },
  },

  // If you need to see a more detailed log, uncomment the following line:
  // logLevel: "trace",
});
