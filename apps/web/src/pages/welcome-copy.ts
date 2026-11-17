// Test server only: the signed-out home page for the Rakazo × Wuying deployment speaks Chinese
// and English from this one table rather than the app catalogs, so it can carry marketing copy
// the product itself never shows.

export type WelcomeLanguage = "zh" | "en";

type Copy = Record<WelcomeLanguage, string>;

export type BotRole = {
  /** The department colour, set in welcome.css. */
  tone: "research" | "admin" | "operations" | "data" | "it" | "creative";
  number: string;
  name: { zh: string; en: string };
  title: Copy;
  department: Copy;
  does: Copy;
  tryIt: Copy;
};

export const ROLES: BotRole[] = [
  {
    tone: "research",
    number: "RK-0001",
    name: { zh: "小研", en: "Scout" },
    title: { zh: "研究员", en: "Researcher" },
    department: { zh: "调研部", en: "Research" },
    does: {
      zh: "联网搜索、读网页，写成带来源的调研报告",
      en: "Searches the web, reads the pages, writes a sourced report",
    },
    tryIt: {
      zh: "调研国内 AI 眼镜市场，列出主要玩家和价格，附上来源链接。",
      en: "Research the AI glasses market in China: main players, prices, with source links.",
    },
  },
  {
    tone: "admin",
    number: "RK-0002",
    name: { zh: "小纪", en: "Minute" },
    title: { zh: "会议秘书", en: "Meeting secretary" },
    department: { zh: "行政部", en: "Admin" },
    does: {
      zh: "把会议记录整理成纪要，拎出待办和负责人",
      en: "Turns meeting notes into minutes with action items and owners",
    },
    tryIt: {
      zh: "把这段会议记录整理成纪要，列出待办、负责人和截止日期。",
      en: "Turn these meeting notes into minutes with action items, owners and due dates.",
    },
  },
  {
    tone: "operations",
    number: "RK-0003",
    name: { zh: "小周", en: "Friday" },
    title: { zh: "周报助理", en: "Weekly-report assistant" },
    department: { zh: "运营部", en: "Operations" },
    does: {
      zh: "按时间表自己开工，按时写好周报",
      en: "Starts on a schedule and has the weekly report ready on time",
    },
    tryIt: {
      zh: "每周五下午 5 点，根据本周的群聊和看板写一份周报发到群里。",
      en: "Every Friday at 5 pm, write the weekly report from this week's threads and board.",
    },
  },
  {
    tone: "data",
    number: "RK-0004",
    name: { zh: "小数", en: "Tally" },
    title: { zh: "数据分析师", en: "Data analyst" },
    department: { zh: "数据部", en: "Data" },
    does: {
      zh: "读表格、算数字、画图，再告诉你结论",
      en: "Reads spreadsheets, does the maths, draws the chart, tells you what it means",
    },
    tryIt: {
      zh: "分析这份销售表，找出下滑最快的三个品类，并画一张图。",
      en: "Analyse this sales sheet, find the three fastest-falling categories and chart them.",
    },
  },
  {
    tone: "it",
    number: "RK-0005",
    name: { zh: "小操", en: "Pilot" },
    title: { zh: "电脑操作员", en: "Computer operator" },
    department: { zh: "IT 部", en: "IT" },
    does: {
      zh: "在无影云电脑上点鼠标、敲键盘、跑命令、改文件",
      en: "Clicks, types, runs commands and edits files on the Wuying cloud PC",
    },
    tryIt: {
      zh: "在云电脑上打开 Excel，把文件夹里的 30 张表汇总成一张。",
      en: "Open Excel on the cloud PC and merge the 30 sheets in this folder into one.",
    },
  },
  {
    tone: "creative",
    number: "RK-0006",
    name: { zh: "小影", en: "Reel" },
    title: { zh: "视频导演", en: "Video director" },
    department: { zh: "创意部", en: "Creative" },
    does: {
      zh: "写好提示词，用万相 Wan 3.0 生成视频",
      en: "Writes the prompt and generates the video with Wan 3.0",
    },
    tryIt: {
      zh: "用万相 Wan 3.0 生成一段产品宣传短视频，先把提示词给我看。",
      en: "Make a short product video with Wan 3.0, and show me the prompt first.",
    },
  },
];

export const RELAY = {
  title: { zh: "接力", en: "Relay" },
  does: {
    zh: "一个 Bot 做完，把结果交给下一个",
    en: "One bot finishes and hands the result to the next",
  },
  tryIt: {
    zh: "让小研查完资料，交给小影做成一段短片。",
    en: "Have Scout hand its findings to Reel for a short clip.",
  },
} satisfies Pick<BotRole, "title" | "does" | "tryIt">;

export const COPY = {
  brand: { zh: "Rakazo × 无影", en: "Rakazo × Wuying" },
  language: { zh: "语言", en: "Language" },
  signIn: { zh: "登录", en: "Sign in" },
  signUp: { zh: "注册账号", en: "Create account" },
  headline: { zh: "招一个 Bot 同事", en: "Hire a bot coworker" },
  lede: {
    zh: "Rakazo × 无影 Bot 集成服务：在群聊里给 Bot 派活，它在阿里云无影云电脑（Windows）上动手做完。你可以随时看它的屏幕，也可以接管。",
    en: "A bot service built on Rakazo and Alibaba Cloud Wuying. Give a bot work in a chat thread and it gets it done on a Wuying cloud Windows PC, while you watch the screen or take over.",
  },
  seats: { zh: "测试服务，账号名额有限", en: "Test service with limited seats" },
  nextRole: { zh: "换一个岗位", en: "Next role" },
  badgeHint: { zh: "拖一下工牌", en: "Give the badge a tug" },
  badgeLabel: { zh: "Bot 工牌", en: "Bot badge" },
  fields: {
    number: { zh: "工号", en: "No." },
    department: { zh: "部门", en: "Dept" },
    desk: { zh: "工位", en: "Desk" },
    joined: { zh: "入职", en: "Joined" },
  },
  desk: { zh: "无影云电脑", en: "Wuying PC" },
  onboardingTitle: { zh: "入职只要三步", en: "Onboarding takes three steps" },
  steps: [
    {
      zh: "登录，新建一个 Bot：起名字、定岗位、写一句工作说明。",
      en: "Sign in and create a bot: give it a name, a role and a one-line brief.",
    },
    {
      zh: "在群聊里 @ 它派活。输入 / 可以调用技能，比如「网页调研报告」「会议纪要」。",
      en: "Mention it in a thread with the task. Type / for built-in skills like research reports and meeting minutes.",
    },
    {
      zh: "它在无影云电脑上开软件、跑命令、改文件，进度实时可见；需要登录或确认时，会请你接管。",
      en: "It opens apps, runs commands and edits files on the Wuying cloud PC with live progress. When it needs a login or your OK, it asks you to take over.",
    },
  ] satisfies Copy[],
  rolesTitle: { zh: "岗位说明：派什么活都行", en: "Open roles, and what to ask them" },
  rolesColumns: {
    role: { zh: "岗位", en: "Role" },
    does: { zh: "能做什么", en: "What it does" },
    tryIt: { zh: "试试这样派活", en: "Try saying" },
  },
  deskTitle: { zh: "工位配置单", en: "What's at its desk" },
  deskRows: [
    {
      item: { zh: "Rakazo", en: "Rakazo" },
      role: { zh: "办公室", en: "The office" },
      notes: {
        zh: "群聊、Bot、技能、记忆、定时任务和看板。开源项目。",
        en: "Threads, bots, skills, memory, schedules and the board. Open source.",
      },
    },
    {
      item: { zh: "无影云电脑", en: "Wuying cloud PC" },
      role: { zh: "工位上的电脑", en: "The desk computer" },
      notes: {
        zh: "一台真的 Windows：命令行、文件、屏幕、鼠标和键盘。",
        en: "A real Windows PC: command line, files, screen, mouse and keyboard.",
      },
    },
    {
      item: { zh: "你", en: "You" },
      role: { zh: "主管", en: "The manager" },
      notes: {
        zh: "实时看屏幕，随时接管；Bot 需要登录或确认时会叫你。",
        en: "Watch the screen live and take over any time; the bot calls you for logins and approvals.",
      },
    },
  ] satisfies { item: Copy; role: Copy; notes: Copy }[],
  approved: { zh: "已批准", en: "APPROVED" },
  closeTitle: { zh: "今天就让第一个 Bot 入职", en: "Onboard your first bot today" },
  openSource: { zh: "Rakazo 开源项目", en: "Rakazo on GitHub" },
} as const;
