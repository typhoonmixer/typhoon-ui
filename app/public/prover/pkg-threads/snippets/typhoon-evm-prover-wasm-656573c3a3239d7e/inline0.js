export function rpc_post_sync(url, body) {
  const x = new XMLHttpRequest();
  x.open('POST', url, false);
  x.setRequestHeader('Content-Type', 'application/json');
  x.send(body);
  if (x.status !== 200) throw new Error('HTTP ' + x.status + ' ' + x.statusText);
  return x.responseText;
}