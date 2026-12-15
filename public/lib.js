export async function api(path, opts = {}) {
  const headers = { ...(opts.headers ?? {}) };
  let body;
  if (opts.body) {
    headers['content-type'] = 'application/json';
    const text = JSON.stringify(opts.body);
    // Большое тело (импорт базы с фото) сжимаем: 20 МБ → ~10 МБ. Это вдвое
    // меньше грузить по сети, и прокси на медленном канале не успевает
    // оборвать запрос по таймауту. Браузеры без CompressionStream отправят
    // несжатое — сервер принимает оба варианта.
    if (text.length > 512 * 1024 && typeof CompressionStream === 'function') {
      try {
        const gz = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
        body = await new Response(gz).arrayBuffer();
        headers['content-encoding'] = 'gzip';
      } catch {
        body = text;
      }
    } else {
      body = text;
    }
  }
  const res = await fetch(path, { ...opts, headers, body });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!res.ok) {
    // 413 приходит ДВУМЯ разными путями, и лечатся они по-разному:
    //   • от приложения — JSON с понятным текстом, его и показываем;
    //   • от прокси (nginx) — HTML-страница, JSON не разбирается, и
    //     пользователь видел голое «HTTP 413» без единой подсказки.
    // Второй случай — самый частый при переносе базы на новый сервер:
    // nginx по умолчанию не принимает тело больше мегабайта, и выгрузка
    // с фото упирается в него раньше, чем в приложение.
    let msg = data?.error?.message ?? `HTTP ${res.status}`;
    if (res.status === 413 && !data?.error?.message) {
      msg = 'файл слишком большой: его не принял веб-сервер перед приложением '
        + '(HTTP 413). Увеличьте client_max_body_size в настройках nginx '
        + '(в deploy/nginx-oknaprofi.conf это 160m) и перезагрузите его.';
    } else if ([502, 503, 504].includes(res.status) && !data?.error?.message) {
      // Прокси не дождался приложения: запрос мог ещё выполняться на сервере
      // или оборваться по таймауту (долгий импорт на медленном диске).
      // Говорим об этом прямо, чтобы пользователь проверил данные, а не
      // повторял импорт вслепую.
      msg = `веб-сервер перед приложением не дождался ответа (HTTP ${res.status}). `
        + 'Возможно, запрос ещё выполняется на сервере или оборвался по таймауту '
        + 'прокси. Проверьте, появились ли данные, прежде чем повторять импорт.';
    }
    // details несёт машинную причину (например, список непересчитанных
    // позиций) — без него интерфейс может показать только общий текст.
    throw Object.assign(new Error(msg), {
      status: res.status,
      code: data?.error?.code ?? null,
      details: data?.error?.details ?? null,
    });
  }
  return data;
}

export const money = (cents) => (cents / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v !== null && v !== undefined) node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}
