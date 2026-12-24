export function tell(channel, text) {
  const c = new BroadcastChannel(channel);
  c.postMessage(text);
  c.close();
}