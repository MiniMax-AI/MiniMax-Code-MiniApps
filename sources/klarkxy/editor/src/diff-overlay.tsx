export function AiBanner({ patchId, count, onUndo, onClose }: any) {
  return (
    <div className="ai-banner">
      <span>AI 修改了 {count} 个块</span>
      <button onClick={() => onUndo(patchId)}>撤回</button>
      <button onClick={onClose}>知道了</button>
    </div>
  );
}
