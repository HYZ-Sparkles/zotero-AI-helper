/** 附件删除/回收站观察者由对话持久化 ticket 接管，本 ticket 不注册观察者。 */
const notifier = {
  id: "notifier",
  register(): void {},
  unregister(): void {},
};

export default notifier;
