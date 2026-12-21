export interface ReloadRuntime {
	baseUri: string;
	href: string;
	fetch: typeof fetch;
	registrations: () => Promise<readonly ServiceWorkerRegistration[]>;
	cacheKeys: () => Promise<string[]>;
	deleteCache: (key: string) => Promise<boolean>;
	navigate: (url: string) => void;
}

// Cache APIs may be denied, or a worker operation may never settle. Neither should
// prevent the network navigation once the fresh entry document is reachable.
async function bestEffort<T>(operation: () => Promise<T>, fallback: T): Promise<T> {
	let timer: ReturnType<typeof setTimeout>;
	try {
		return await Promise.race([
			Promise.resolve().then(operation),
			new Promise<T>((resolve) => { timer = setTimeout(() => resolve(fallback), 3000); }),
		]);
	} catch { return fallback; }
	finally { clearTimeout(timer); }
}

/** Reload application assets without deleting saved settings or other applications' caches. */
export async function reloadWebApplication(disconnect: () => void, runtime: ReloadRuntime = {
	baseUri: document.baseURI,
	href: location.href,
	fetch: window.fetch.bind(window),
	registrations: () => navigator.serviceWorker?.getRegistrations() ?? Promise.resolve([]),
	cacheKeys: () => window.caches?.keys() ?? Promise.resolve([]),
	deleteCache: (key) => window.caches.delete(key),
	navigate: (url) => location.replace(url),
}): Promise<void> {
	const base = new URL('./', runtime.baseUri);
	// Navigate to the real entry document, not a client-side route which may only
	// work while the old service worker is installed.
	const target = new URL('index.html', base);
	target.searchParams.set('ngsw-bypass', 'true');
	target.searchParams.set('app-reload', String(Date.now()));
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 15000);
	try {
		const response = await runtime.fetch(target.href, { cache: 'reload', signal: controller.signal });
		if (!response.ok) throw new Error('更新先に接続できませんでした。通信環境を確認してください。');
	} finally { clearTimeout(timeout); }
	const [registrations, keys] = await Promise.all([
		bestEffort(() => runtime.registrations(), []),
		bestEffort(() => runtime.cacheKeys(), []),
	]);
	await Promise.all([
		...registrations.filter((registration) => registration.scope === base.href &&
			[registration.active, registration.waiting, registration.installing].some((worker) =>
				worker && worker.scriptURL === new URL('ngsw-worker.js', base).href))
			.map((registration) => bestEffort(() => registration.unregister(), false)),
		...keys.filter((key) => key.startsWith(`ngsw:${base.pathname}:`))
			.map((key) => bestEffort(() => runtime.deleteCache(key), false)),
	]);
	try { disconnect(); } finally { runtime.navigate(target.href); }
}
