    /**
     * ============================================================================
     * 事件监听：键盘快捷键 & 划词右键菜单
     * ============================================================================
     */
    function isEditPage() {
        return /\/p\/\d+\/edit/.test(location.pathname) || /\/edit/.test(location.pathname);
    }

    window.addEventListener('keydown', function(e) {
        const key = typeof e.key === 'string' ? e.key.toLowerCase() : '';
        const typing = isTypingTarget(e.target);
        if (key === 'escape') removeSelectionContextMenu();
        if (!key) return;

        if (window._isImmersive && _homeState.view === 'item' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
            if (key === 'j' || key === 'arrowright') {
                e.preventDefault();
                navigateHomeItem(1);
                return;
            }
            if (key === 'k' || key === 'arrowleft') {
                e.preventDefault();
                navigateHomeItem(-1);
                return;
            }
        }

        if (window._isImmersive && _followState.view === 'item' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
            if (key === 'j' || key === 'arrowright') {
                e.preventDefault();
                navigateFollowItem(1);
                return;
            }
            if (key === 'k' || key === 'arrowleft') {
                e.preventDefault();
                navigateFollowItem(-1);
                return;
            }
        }

        if (window._isImmersive && _questionState.view === 'answer' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
            if (key === 'j' || key === 'arrowright') {
                e.preventDefault();
                navigateQuestionAnswer(1);
                return;
            }
            if (key === 'k' || key === 'arrowleft') {
                e.preventDefault();
                navigateQuestionAnswer(-1);
                return;
            }
        }

        if (e.ctrlKey || e.metaKey) {
            if (key === 'e') {
                if (isEditPage()) return;
                e.preventDefault();
                window.toggleImmersiveMode();
            } else if (key === 'h' && window._isImmersive) {
                e.preventDefault();
                window._uiHidden = !window._uiHidden;
                document.body.classList.toggle('zh-ui-hidden', window._uiHidden);
            }
        }

        //  T 切换翻译面板 
        if (key === 't' && window._isImmersive && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            const translateBtn = document.getElementById('zh-translate-btn');
            if(translateBtn) translateBtn.click();
        }
        
    });

    // 划词右键菜单
    document.addEventListener('contextmenu', function(e) {
        if(!window._isImmersive) return;
        const sel = window.getSelection().toString().trim();
        if(!sel) return;

        const anchorNode = window.getSelection().anchorNode;
        const anchorEl = anchorNode && anchorNode.nodeType === Node.ELEMENT_NODE ? anchorNode : anchorNode?.parentElement;
        const paraNode = anchorEl ? anchorEl.closest('p, blockquote, li, table') : null;
        const contextText = paraNode ? paraNode.innerText : "无额外上下文";

        e.preventDefault();
        showSelectionContextMenu(e, sel, contextText);
    });



    // 让知乎原生评论/回复弹窗跟随当前沉浸主题。
    // 这类弹窗挂在 body 下（#immersive-wrapper 之外），知乎各版本 class 名不一，
    // 且常见做法是「先挂载隐藏容器，点击时再改 class/style」。
    // 因此改为：识别可见浮层祖先 + 评论结构，并监听属性变化/点击后补扫。
    const ZH_MODAL_CLASS_RE = /(Modal|Drawer|Dialog|Popup|Overlay|SideSheet|Popover)/;
    const ZH_MODAL_ROLE_RE = /\b(dialog|modal|alertdialog)\b/;
    const ZH_COMMENT_SELECTOR = '.Comments-container, .Comments-content, .CommentContent, [class*="CommentItem"], [class*="CommentList"], [class*="Comments-"]';

    function isOutsideImmersive(el) {
        return !!el && el.nodeType === 1
            && el.id !== 'immersive-wrapper'
            && !el.closest('#immersive-wrapper')
            && !(el.id && el.id.indexOf('zh-') === 0)
            && !el.closest('[id^="zh-"]');
    }

    function isVisibleElement(el) {
        if (!isOutsideImmersive(el)) return false;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    }

    function isBackdrop(el) {
        const cls = (typeof el.className === 'string' ? el.className : '') || '';
        return /backdrop|overlay|mask/i.test(cls) || el.getAttribute('role') === 'presentation';
    }

    function hasCommentUI(el) {
        if (!isOutsideImmersive(el)) return false;
        return !!(el.matches?.(ZH_COMMENT_SELECTOR) || el.querySelector?.(ZH_COMMENT_SELECTOR));
    }

    // 「浮层外壳」：可见、尺寸足够大、fixed/absolute，且带弹窗语义或高 z-index。
    // 遮罩层单独排除，避免把背景刷成不透明纸色盖住正文。
    function isFloatingShell(el) {
        if (!isVisibleElement(el) || isBackdrop(el)) return false;
        const style = window.getComputedStyle(el);
        const positioned = style.position === 'fixed' || style.position === 'absolute';
        if (!positioned) return false;
        const zIndex = parseInt(style.zIndex || '0', 10);
        const highStack = Number.isFinite(zIndex) && zIndex >= 10;
        const cls = (typeof el.className === 'string' ? el.className : '') || '';
        const role = el.getAttribute('role') || '';
        const modalLike = ZH_MODAL_CLASS_RE.test(cls) || ZH_MODAL_ROLE_RE.test(role);
        if (!modalLike && !highStack) return false;
        const rect = el.getBoundingClientRect();
        return rect.width >= 320 && rect.height >= 240;
    }

    function hasFloatingAncestor(el) {
        let cur = el.parentElement;
        while (cur && cur !== document.body) {
            if (isFloatingShell(cur)) return true;
            cur = cur.parentElement;
        }
        return false;
    }

    // 评论容器本身可能是普通文档流，只要它处在浮层祖先内且尺寸足够大，就按弹窗处理。
    function isCommentPopup(el) {
        if (!isVisibleElement(el) || !hasCommentUI(el)) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width < 320 || rect.height < 240) return false;
        // body 被锁滚动也是知乎弹窗打开的强信号，兜住「浮层祖先未命中」的版本。
        return hasFloatingAncestor(el) || isFloatingShell(el) || document.body.style.overflow === 'hidden';
    }

    function isNativeModalCandidate(el) {
        return isFloatingShell(el) || isCommentPopup(el);
    }

    // 判断是否为「白色实心背景」——只给这类区块换主题纸色。
    // 半透明遮罩（rgba(0,0,0,.4) 等）、透明容器不会被命中，避免把遮罩刷成不透明色板盖住正文。
    function isWhiteOpaqueBackground(color) {
        if (typeof color !== 'string' || !color) return false;
        const rgb = color.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+))?\s*\)$/i);
        if (!rgb) return false;
        const r = Number(rgb[1]); const g = Number(rgb[2]); const b = Number(rgb[3]);
        const a = rgb[4] === undefined ? 1 : Number(rgb[4]);
        return a >= 0.95 && r >= 240 && g >= 240 && b >= 240;
    }

    function markWhiteSurfaces(root) {
        if (!root) return;
        const candidates = [root, ...Array.from(root.querySelectorAll('*'))];
        candidates.forEach(el => {
            try {
                const style = window.getComputedStyle(el);
                if (isWhiteOpaqueBackground(style.backgroundColor)) {
                    el.setAttribute('data-zh-themed-surface', '1');
                }
            } catch (e) { /* 计算样式读取失败则跳过 */ }
        });
    }

    function themeNativeModal(node) {
        if (!node || node.nodeType !== 1) return;
        const candidates = [];
        const seen = new Set();
        const addCandidate = el => {
            if (!el || seen.has(el) || !isNativeModalCandidate(el)) return;
            seen.add(el);
            candidates.push(el);
        };

        // 从触发节点向上找外壳，再向下找评论区，取最外层作为主题化根。
        let cur = node;
        while (cur && cur !== document.body) {
            addCandidate(cur);
            cur = cur.parentElement;
        }
        node.querySelectorAll?.('*').forEach(addCandidate);

        candidates.sort((a, b) => (a.contains(b) ? -1 : b.contains(a) ? 1 : 0));
        const roots = [];
        candidates.forEach(el => {
            if (roots.some(root => root.contains(el))) return;
            roots.push(el);
        });
        roots.forEach(el => {
            if (!el.hasAttribute('data-zh-themed-modal')) el.setAttribute('data-zh-themed-modal', '1');
            markWhiteSurfaces(el);
        });
    }

    function scanNativeModals() {
        if (!window._isImmersive) return;
        document.body.querySelectorAll(
            '[role="dialog"], [class*="Modal"], [class*="Drawer"], [class*="Dialog"], [class*="Popover"], [class*="SideSheet"], .Comments-container, [class*="CommentItem"]'
        ).forEach(themeNativeModal);
    }

    let zhModalScanTimer = null;
    function scheduleNativeModalScan(delay = 60) {
        if (zhModalScanTimer) return;
        zhModalScanTimer = setTimeout(() => {
            zhModalScanTimer = null;
            scanNativeModals();
        }, delay);
    }

    const zhModalObserver = new MutationObserver(mutations => {
        if (!window._isImmersive) return;
        let needsScan = false;
        for (const mutation of mutations) {
            if (mutation.type === 'childList') {
                mutation.addedNodes.forEach(node => {
                    if (node.nodeType !== 1) return;
                    themeNativeModal(node);
                    if (hasCommentUI(node) || isFloatingShell(node)) needsScan = true;
                });
            } else if (mutation.type === 'attributes') {
                const target = mutation.target;
                if (target.nodeType !== 1 || !isOutsideImmersive(target)) continue;
                if (isNativeModalCandidate(target) || hasCommentUI(target)) {
                    themeNativeModal(target);
                    needsScan = true;
                }
            }
        }
        if (needsScan) scheduleNativeModalScan(80);
    });
    try {
        zhModalObserver.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['class', 'style']
        });
    } catch (e) {}
    // 点击后补扫：知乎常在点击回调里异步打开评论抽屉，等 DOM 与样式稳定后再处理一次。
    document.addEventListener('click', () => {
        if (!window._isImmersive) return;
        scheduleNativeModalScan(90);
        setTimeout(() => { if (window._isImmersive) scanNativeModals(); }, 380);
    }, true);
    // 进入沉浸模式后再补扫一次（弹窗可能在开启沉浸前已存在）
    window.addEventListener('zh-immersive-change', () => scheduleNativeModalScan(40));

    // 启动：仅在尚未配置收藏夹时后台尝试获取知乎默认收藏夹，不阻塞沉浸模式进入。
    autoInitializeDefaultCollection();

    // 启动：非编辑页且允许默认进入沉浸模式时自动进入（设置页可关闭默认进入，仍可用 Ctrl+E 手动展卷）
    if (!isEditPage() && config.defaultEnterImmersive !== false) window.toggleImmersiveMode();
})();
