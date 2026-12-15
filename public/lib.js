export async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: opts.body ? { 'content-type': 'application/json' } : {},
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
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
