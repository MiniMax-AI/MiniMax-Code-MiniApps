// A page that calls host APIs its manifest never declares.
export async function runTurn(prompt) {
  await window.miniapp.agent.run({ prompt });
  const sessions = await window.miniapp.session.list();
  await window.miniapp.host.navigation.getState();
  navigator.mediaDevices.getUserMedia({ audio: true });
  new Notification('Finished');
  return sessions;
}
