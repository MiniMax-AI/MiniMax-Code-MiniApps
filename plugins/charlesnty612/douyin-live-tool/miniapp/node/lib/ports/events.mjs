// 事件端口：domain 的 emit 由宿主注入；这里只做一层薄封装，
// 让基座不必知道 emit 从哪来，也不在这里实现订阅模型（没有第二个使用者）。

export function createEvents({ emit = () => {} } = {}) {
  return {
    emit: (event, payload) => emit(event, payload),
  };
}
