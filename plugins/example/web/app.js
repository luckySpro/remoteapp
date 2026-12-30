const $ = (id) => document.getElementById(id);

// RemoteApp opens /#computer?name=…&host=…&os=…. Any website can link here too, so this only fills in the form.
function fill() {
  const ask = new URLSearchParams(location.hash.split('?')[1]);
  if (ask.has('host')) $('host').value = ask.get('host');
  if (location.hash === '#help') $('help').scrollIntoView();
}
addEventListener('hashchange', fill);
fill();

$('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('result').textContent = '正在连接…';
  try {
    const reply = await fetch('/api/measure', { method: 'POST', body: JSON.stringify({ host: $('host').value.trim(), port: Number($('port').value) }) });
    const { ms, error } = await reply.json();
    $('result').textContent = error ? '连接不上：' + error : `${ms} 毫秒`;
  } catch {
    $('result').textContent = '插件没有回应，请确认它还在运行。';
  }
});
