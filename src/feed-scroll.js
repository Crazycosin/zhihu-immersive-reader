    const FEED_PREFETCH_GROUP_COUNT = 3;
    const FEED_RETRY_COOLDOWN_MS = 900;
    let _feedScrollController = null;

    function createFeedPrefetchManager(options) {
        const targetGroupCount = Math.max(1, options.targetGroupCount || FEED_PREFETCH_GROUP_COUNT);
        let fillPromise = null;
        let lastError = null;
        let waiters = [];

        const getState = () => options.getState();
        const getQueue = () => {
            const state = getState();
            state.prefetchedGroups = options.normalizeGroups(state.prefetchedGroups || []);
            return state.prefetchedGroups;
        };
        const persist = () => options.persist?.();
        const notifyWaiters = () => {
            const pending = waiters;
            waiters = [];
            pending.forEach(resolve => resolve());
        };
        const waitForQueueChange = () => new Promise(resolve => waiters.push(resolve));
        const getExistingKeys = () => {
            const keys = new Set(options.getVisibleKeys?.() || []);
            getQueue().flat().forEach(item => {
                if (item?.key) keys.add(item.key);
            });
            return keys;
        };

        const fillQueue = async () => {
            const state = getState();
            state.prefetching = true;
            state.prefetchError = '';
            lastError = null;
            try {
                while (getQueue().length < targetGroupCount && !state.exhausted) {
                    const batch = await options.fetchBatch(options.batchSize, getExistingKeys());
                    if (!batch.length) {
                        state.exhausted = true;
                        break;
                    }
                    getQueue().push(batch.slice(0, options.batchSize));
                    persist();
                    notifyWaiters();
                }
            } catch (error) {
                lastError = error instanceof Error ? error : new Error(String(error));
                state.prefetchError = lastError.message || '网络请求失败';
            } finally {
                state.prefetching = false;
                fillPromise = null;
                persist();
                notifyWaiters();
            }
        };

        const ensureBuffered = () => {
            const state = getState();
            if (getQueue().length >= targetGroupCount || state.exhausted) return Promise.resolve();
            if (!fillPromise) fillPromise = fillQueue();
            return fillPromise;
        };

        const takeNext = async () => {
            while (true) {
                const state = getState();
                const queue = getQueue();
                if (queue.length) {
                    const group = queue.shift() || [];
                    state.prefetchError = '';
                    lastError = null;
                    persist();
                    void ensureBuffered();
                    return group;
                }
                if (state.exhausted) return [];

                void ensureBuffered();
                await waitForQueueChange();
                if (!getQueue().length && lastError) {
                    const error = lastError;
                    lastError = null;
                    throw error;
                }
            }
        };

        return {
            state: getState(),
            ensureBuffered,
            takeNext,
            bufferedCount: () => getQueue().length,
            hasNext: () => getQueue().length > 0 || !getState().exhausted,
            isWaitingForNetwork: () => getQueue().length === 0 && !!fillPromise
        };
    }

    function disconnectFeedScrollController() {
        const controller = _feedScrollController;
        if (!controller) return;
        controller.destroy();
        if (_feedScrollController === controller) _feedScrollController = null;
    }

    function setupFeedScrollController({ sentinel, onLoadNext, onCommit, hasNext, labels = {} }) {
        if (!sentinel?.isConnected || typeof onLoadNext !== 'function' || typeof onCommit !== 'function') return null;
        disconnectFeedScrollController();

        sentinel.innerHTML = '';
        sentinel.className = 'zh-feed-load-gate';
        sentinel.setAttribute('aria-live', 'polite');
        sentinel.setAttribute('role', 'progressbar');
        sentinel.setAttribute('aria-valuemin', '0');
        sentinel.setAttribute('aria-valuemax', '100');
        sentinel.setAttribute('aria-valuenow', '0');
        const indicator = document.createElement('span');
        indicator.className = 'zh-feed-load-indicator';
        indicator.setAttribute('aria-hidden', 'true');
        const progressRing = document.createElement('span');
        progressRing.className = 'zh-feed-load-ring';
        const progressValue = document.createElement('span');
        progressValue.className = 'zh-feed-load-value';
        progressValue.textContent = '0%';
        progressRing.appendChild(progressValue);
        indicator.appendChild(progressRing);
        const status = document.createElement('span');
        status.className = 'zh-feed-load-label';
        sentinel.appendChild(indicator);
        sentinel.appendChild(status);

        // 滚动加载改为「接近底部自动加载」，不再劫持滚轮做拉力计量。
        // 旧实现：每次 wheel/touchmove 都 preventDefault + rAF 强制 scrollTo 到底部，
        // 且 260ms 不继续滚就把进度清零，表现为回弹、必须快速连滚几次才触发。
        const controller = {
            destroyed: false,
            loading: false,
            userIntent: false,
            retryAfter: 0,
            observer: null,
            requestAdvance: null,
            retry: null,
            destroy: null
        };

        const setPullRatio = ratio => {
            const safeRatio = Math.max(0, Math.min(1, ratio));
            const percent = Math.round(safeRatio * 100);
            sentinel.style.setProperty('--zh-feed-pull-ratio', String(safeRatio));
            sentinel.style.setProperty('--zh-feed-progress-angle', `${safeRatio * 360}deg`);
            sentinel.style.height = `${Math.round(104 * safeRatio)}px`;
            sentinel.setAttribute('aria-valuenow', String(percent));
            progressValue.textContent = `${percent}%`;
        };

        const requestAdvance = async () => {
            if (controller.destroyed || controller.loading || !sentinel.isConnected) return;
            if (Date.now() < controller.retryAfter) return;
            if (typeof hasNext === 'function' && !hasNext()) {
                void onCommit([], controller, status);
                return;
            }
            // 消费本次「用户主动下滑」意图：加载完成后必须再次由用户触发，
            // 防止重建控制器 / 惯性滚动导致无人干预的连锁加载。
            controller.userIntent = false;
            controller.loading = true;
            sentinel.classList.remove('is-error');
            sentinel.classList.add('is-loading');
            setPullRatio(1);
            sentinel.setAttribute('aria-busy', 'true');
            progressValue.textContent = '...';
            status.textContent = labels.loading || '正在准备下一组...';
            try {
                // 直接等待数据就绪，不再加 400~700ms 的人为延迟。
                const result = await onLoadNext(controller, status);
                if (controller.destroyed) return;
                await onCommit(result, controller, status);
                // 增量追加不会重建加载门，这里手动复位视觉状态并释放锁。
                controller.loading = false;
                if (!controller.destroyed) {
                    sentinel.classList.remove('is-loading');
                    setPullRatio(0);
                    sentinel.setAttribute('aria-busy', 'false');
                    status.textContent = '';
                }
            } catch (error) {
                if (controller.destroyed) return;
                controller.loading = false;
                controller.retryAfter = Date.now() + FEED_RETRY_COOLDOWN_MS;
                sentinel.classList.remove('is-loading');
                sentinel.classList.add('is-error');
                setPullRatio(0.72);
                sentinel.setAttribute('aria-busy', 'false');
                status.textContent = labels.error || '网络未跟上，继续向下滚动重试';
            }
        };

        // 只有加载门真正接近视口底部时才允许触发。
        // 之前用 1.5 屏的宽范围，加载后重新定位到新批次开头时 sentinel 仍在范围内，
        // 新控制器一挂载就再次触发，造成「一直加载」。
        const gateIsVisible = () => {
            const rect = sentinel.getBoundingClientRect();
            const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;
            return rect.top <= viewportHeight + 80 && rect.bottom >= viewportHeight - 120;
        };

        const maybeAdvance = () => {
            if (controller.destroyed || controller.loading || !controller.userIntent || !gateIsVisible()) return;
            void requestAdvance();
        };

        // 所有监听都是 passive：不再阻止浏览器默认滚动，彻底消除回弹/卡顿。
        // scroll 只负责检查位置，不授予「用户意图」——否则加载后的程序性 scrollTo
        // 也会把它点亮，从而连锁加载；意图只由真实输入事件授予。
        const onScroll = () => maybeAdvance();
        const onWheel = event => {
            if (event.deltaY <= 0) return;
            controller.userIntent = true;
            maybeAdvance();
        };
        const onTouchStart = () => { controller.userIntent = true; };
        const onTouchMove = () => maybeAdvance();
        const onPointerDown = () => { controller.userIntent = true; };
        const onKeyDown = event => {
            if (['PageDown', 'End', 'ArrowDown', ' '].includes(event.key)) {
                controller.userIntent = true;
                maybeAdvance();
            }
        };

        controller.requestAdvance = requestAdvance;
        controller.retry = requestAdvance;
        controller.destroy = () => {
            if (controller.destroyed) return;
            controller.destroyed = true;
            controller.observer?.disconnect();
            window.removeEventListener('scroll', onScroll);
            window.removeEventListener('wheel', onWheel);
            window.removeEventListener('touchstart', onTouchStart);
            window.removeEventListener('touchmove', onTouchMove);
            window.removeEventListener('pointerdown', onPointerDown);
            window.removeEventListener('keydown', onKeyDown);
            document.documentElement.classList.remove('zh-feed-scroll-snap');
            sentinel.classList.remove('is-pulling', 'is-loading', 'is-error');
            sentinel.style.removeProperty('--zh-feed-pull-ratio');
            sentinel.style.removeProperty('--zh-feed-progress-angle');
            sentinel.style.removeProperty('height');
        };

        if (typeof IntersectionObserver === 'function') {
            controller.observer = new IntersectionObserver(entries => {
                if (entries.some(entry => entry.isIntersecting)) maybeAdvance();
            }, { rootMargin: '0px 0px 15% 0px' });
            controller.observer.observe(sentinel);
        }
        window.addEventListener('scroll', onScroll, { passive: true });
        window.addEventListener('wheel', onWheel, { passive: true });
        window.addEventListener('touchstart', onTouchStart, { passive: true });
        window.addEventListener('touchmove', onTouchMove, { passive: true });
        window.addEventListener('pointerdown', onPointerDown, { passive: true });
        window.addEventListener('keydown', onKeyDown, { passive: true });
        _feedScrollController = controller;
        return controller;
    }

    function getFeedAnchorScrollTop(element) {
        if (!element) return 0;
        if (typeof element.getBoundingClientRect === 'function') {
            return Math.max(0, Math.round(element.getBoundingClientRect().top + window.scrollY - 12));
        }
        return Math.max(0, Number(element.offsetTop) || 0);
    }
