export function SelectionMenu({ menu, onPick, onClose }: any) {
  if (!menu) return null;
  return (
    <>
      <div className="ctx-backdrop" onClick={onClose} />
      <div className="ctx-menu" style={{ left: menu.x, top: menu.y }}>
        <button onClick={() => onPick(menu.text)}>问 AI</button>
      </div>
    </>
  );
}
