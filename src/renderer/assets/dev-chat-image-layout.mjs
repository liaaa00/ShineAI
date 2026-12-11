// Shared presentation for attachments and Markdown images. Image loading and
// session file permissions stay in the existing ChatImage component.
//
// 呈现原则：图片就是图片。不加外框、不加文件名脚注、不加「点击放大」按钮，
// 也不弹「展开完整图片」这种操作条——那些都是把图片当「文件」在管理，
// 放在对话里显得生硬。这里只做三件事：按原始比例完整显示、过高的图限高、
// 点一下打开大图预览（预览组件本身支持缩放与关闭）。
export function createChatImagePresentation(React, ChatImage, Preview, { useSessionId, localPath, isEnglish, extract = () => [] }) {
  const h = React.createElement;
  // 超过这个高度就先截住，避免一张长截图把整屏撑开；点开预览可看完整图。
  const tallLimit = 520;
  function ImageCard({ src, name, onPreview, onContextMenu, feedback, english = false, fallbackMode = 'error' }) {
    const frame = React.useRef(null);
    const [width, setWidth] = React.useState(0);
    const [natural, setNatural] = React.useState(null);
    React.useEffect(() => {
      const element = frame.current;
      if (!element) return;
      const observer = new ResizeObserver(entries => setWidth(entries[0].contentRect.width));
      observer.observe(element);
      return () => observer.disconnect();
    }, []);
    const dimensions = natural?.src === src ? natural : null;
    // 只有「按可用宽度缩放后仍然很高」的图才限高，普通截图与竖图都完整显示。
    const tall = !!dimensions && width > 0 && dimensions.height * Math.min(1, width / dimensions.width) > tallLimit;
    return h('span', {
      ref: frame,
      className: 'shine-chat-image-card' + (tall ? ' is-tall' : ''),
      'data-chat-image': name,
      onContextMenu
    },
      h('button', {
        type: 'button', className: 'shine-chat-image-open',
        onClick: () => onPreview(src),
        'aria-label': name, title: english ? 'Click to view larger' : '点击查看大图'
      },
        h('span', { className: 'shine-chat-image-viewport', style: tall ? { maxHeight: `${tallLimit}px` } : void 0 },
          h(ChatImage, {
            src, alt: name, loading: 'lazy', draggable: false,
            fallbackMode,
            className: 'shine-chat-image-content',
            onLoad: event => {
              const image = event.currentTarget;
              setNatural({ src, width: image.naturalWidth, height: image.naturalHeight });
            }
          }),
          // 限高时底部压一层极淡渐变，暗示「下面还有」，不再写文字说明。
          tall && h('span', { className: 'shine-chat-image-fade', 'aria-hidden': true })
        )
      ),
      feedback && h('span', { className: 'shine-chat-image-feedback', role: 'status' }, feedback.message)
    );
  }
  function MarkdownImage({ src = '', alt = '', title }) {
    const [preview, setPreview] = React.useState(null);
    const sessionId = useSessionId();
    const english = isEnglish();
    const name = alt || title || (english ? 'Image' : '图片');
    return h(React.Fragment, null,
      h(ImageCard, { src, name, onPreview: setPreview, english }),
      h(Preview, { imageUrl: preview, imagePath: localPath(src) || undefined, sessionId, onClose: () => setPreview(null) })
    );
  }
  // 工具结果里的图片：读图工具的返回常常就是一张图，之前只能看到一段文本/路径。
  // 这里把工具结果里出现的图片路径铺成图片，和正文里的图片长得完全一样，
  // 点开还是同一个大图预览。既可以外部传 paths，也可以只传 value 让它自己抽。
  //
  // 关键：工具输出是纯文本，正则只能猜「看着像路径」。命令源码、日志、文件清单里
  // 出现 `1.png`、`a.png` 这类片段时，猜出来的路径根本不存在。所以要先真正读一次：
  // 读成功的才渲染，读失败的直接不显示——绝不把「图片加载失败」这种占位留在正文里。
  function ToolResultImages({ value, paths: given }) {
    const [preview, setPreview] = React.useState(null);
    const [loaded, setLoaded] = React.useState([]);
    const sessionId = useSessionId();
    const english = isEnglish();
    const paths = React.useMemo(() => {
      if (Array.isArray(given)) return given;
      try { return extract(value || "", 6); } catch { return []; }
    }, [value, given]);
    const key = React.useMemo(
      () => paths.map(item => (typeof item === 'string' ? item : item?.path || '')).join('\n'),
      [paths]
    );
    React.useEffect(() => {
      const list = key ? key.split('\n').filter(Boolean) : [];
      if (!list.length) { setLoaded([]); return; }
      let cancelled = false;
      const readers = (window.development?.chatFiles?.readImage) ? Promise.all(list.map(async (path, index) => {
        try {
          const image = await window.development.chatFiles.readImage(path, sessionId ? { sessionId } : void 0);
          if (!image || image.kind !== 'image' || typeof image.dataUrl !== 'string' || !image.dataUrl) return null;
          const named = typeof paths[index] === 'string' ? null : paths[index]?.name;
          return { path, name: named || path.split(/[\\/]/).pop() || path, src: image.dataUrl };
        } catch { return null; }
      })) : Promise.resolve([]);
      readers.then(items => {
        if (cancelled) return;
        setLoaded(items.filter(Boolean));
      }).catch(() => { if (!cancelled) setLoaded([]); });
      return () => { cancelled = true; };
    }, [key, sessionId]);
    if (!loaded.length) return null;
    // 预览用原始本地路径（能拿到文件路径时优先用它，便于缩放/定位），没有则退回 data URL。
    const previewItem = loaded.find(item => item.src === preview);
    return h(React.Fragment, null,
      h('span', { className: 'shine-chat-image-grid is-multiple shine-tool-image-grid' },
        loaded.map((item, index) => h(ImageCard, {
          key: `${item.path}-${index}`,
          // 已经是 data URL，ChatImage 会直接把它当最终地址使用，不再二次读盘。
          src: item.src, name: item.name,
          onPreview: setPreview, english
        }))),
      h(Preview, { imageUrl: preview, imagePath: previewItem ? localPath(previewItem.path) || undefined : undefined, sessionId, onClose: () => setPreview(null) })
    );
  }
  return { ImageCard, MarkdownImage, ToolResultImages };
}
