/* global __dirname */
/* Local, offline React Native Web rendering of the real victory foreground.
 * Usage: node scripts/render-victory-preview.cjs /absolute/output-dir
 * No app login, API, audio, advertising, server or production configuration is loaded.
 */
const fs = require('node:fs');
const path = require('node:path');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const web = require('react-native-web');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const out = path.resolve(process.argv[2] || '/private/tmp/evrenthia-victory-preview');
fs.mkdirSync(out, { recursive: true });
const fontRoot = path.join(root, 'node_modules/@expo/vector-icons/build/vendor/react-native-vector-icons');
const glyphs = require(path.join(fontRoot, 'glyphmaps/MaterialCommunityIcons.json'));
const font = fs.readFileSync(path.join(fontRoot, 'Fonts/MaterialCommunityIcons.ttf')).toString('base64');
const variants = [
  { name: 'narrow-routine', width: 320, height: 568, fontScale: 1, milestone: false },
  { name: 'standard-milestone', width: 390, height: 844, fontScale: 1, milestone: true },
  { name: 'large-text', width: 390, height: 844, fontScale: 1.6, milestone: true },
  ...[0, .5, 1].map((fraction, i) => ({ name: ['routine-xp-start', 'routine-xp-middle', 'routine-xp-end'][i], width: 390, height: 844, fontScale: 1, milestone: false, fraction })),
  ...[0, 220, 410, 830].map((time, i) => ({ name: ['shield-wait', 'shield-reveal', 'check-highlight', 'shield-xp-fill'][i],
    width: 390, height: 844, fontScale: 1, milestone: false, presentation: time / 1200 })),
];
function imageSource(file) {
  const bytes = fs.readFileSync(file);
  return { uri: 'data:image/png;base64,' + bytes.toString('base64'), width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}
for (const variant of variants) {
  const cache = new Map();
  // Map the existing SVG drawing primitives to their equivalent DOM elements.
  // All paths/colors are the actual component's; this is web evidence, not native iOS.
  const svg = Object.fromEntries(Object.entries({ default: 'svg', Svg: 'svg', G: 'g', Circle: 'circle', Defs: 'defs',
    LinearGradient: 'linearGradient', RadialGradient: 'radialGradient', Mask: 'mask', Image: 'image', Path: 'path', Rect: 'rect', Stop: 'stop' }).map(([name, tag]) => [name, props => {
      const { accessible, accessibilityElementsHidden, pointerEvents, testID, ...rest } = props;
      if (testID) rest['data-testid'] = testID;
      if (tag === 'image' && rest.href?.uri) rest.href = rest.href.uri;
      if (tag === 'mask') { rest.style = { ...rest.style, maskType: rest.maskType }; delete rest.maskType; }
      return React.createElement(tag, rest);
    }]));
  svg.__esModule = true;
  const native = { ...web, useWindowDimensions: () => ({ ...variant, scale: 1 }),
    Text: React.forwardRef(function PreviewText(props, ref) {
      const style = web.StyleSheet.flatten(props.style) || {};
      return React.createElement(web.Text, { ...props, ref, style: [props.style, {
        ...(style.fontSize ? { fontSize: style.fontSize * variant.fontScale } : {}),
        ...(style.lineHeight ? { lineHeight: style.lineHeight * variant.fontScale } : {}),
      }] });
    }) };
  function load(file) {
    if (!path.extname(file)) file += fs.existsSync(file + '.tsx') ? '.tsx' : '.ts';
    if (file.endsWith('.png')) return imageSource(file);
    if (cache.has(file)) return cache.get(file);
    const exports = {}; cache.set(file, exports);
    const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { fileName: file, compilerOptions: {
      module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
    } }).outputText;
    new Function('require', 'exports', source)(id => {
      // Native onLayout does not run in server rendering. Emit the real button's
      // SVG and update only its measured paths after DOM layout below.
      if (id === 'react') return file.endsWith('/ButtonSurface.tsx') ? { ...React,
        useState: () => [{ width: 1, height: 1 }, () => {}] } : React;
      if (id === 'react/jsx-runtime') return require(id);
      if (id === 'react-native') return native;
      if (id === 'react-native-svg') return svg;
      if (id === 'react-native-safe-area-context') return { useSafeAreaInsets: () => ({ top: 24, bottom: 24, left: 0, right: 0 }) };
      if (id === '@expo/vector-icons/MaterialCommunityIcons') return { __esModule: true,
        default: ({ name, size, color }) => React.createElement(web.Text, { 'aria-hidden': true,
          style: { fontFamily: 'MaterialCommunityIcons', fontSize: size, lineHeight: size + 4, color } }, String.fromCodePoint(glyphs[name])) };
      if (id.endsWith('/context/GameFeedbackContext')) return { useInteractionFeedback: () => () => {} };
      if (id.endsWith('/avatar/scene')) return { DEFAULT_AVATAR_SCENE: imageSource(path.join(root, 'assets/avatar/v2/backgrounds/castle-garden.png')) };
      // Same registered images and shared nineSliceRegions geometry as native
      // FantasyMaterial. Browser measurement stands in for native onLayout.
      if (id.endsWith('/FantasyMaterial')) return { __esModule: true, default: ({ kind, opacity = 1 }) =>
        React.createElement(web.View, { dataSet: { previewMaterial: kind }, 'aria-hidden': true, pointerEvents: 'none', style: [web.StyleSheet.absoluteFill, { opacity }] }) };
      if (id.endsWith('/ButtonSurface')) {
        const real = load(path.resolve(path.dirname(file), id));
        return { ...real, __esModule: true, default: props => React.createElement(web.View, { dataSet: { previewBezel: 'true' }, 'aria-hidden': true,
          pointerEvents: 'none', style: web.StyleSheet.absoluteFill }, React.createElement(real.default, props)) };
      }
      if (id.startsWith('.')) return load(path.resolve(path.dirname(file), id));
      throw new Error('Unexpected preview dependency: ' + id);
    }, exports);
    return exports;
  }
  const Panel = load(path.join(root, 'src/components/VictoryPanel.tsx')).default;
  const { completionEvent, completionFrame, completionXpProgress } = load(path.join(root, 'src/feedback/completion.ts'));
  const previousXp = variant.milestone ? 90 : 40, xp = 35;
  const progression = variant.milestone
    ? { level: 2, previousLevel: 1, xpIntoLevel: 25, xpForNextLevel: 125, xpToNextLevel: 100 }
    : { level: 1, previousLevel: 1, xpIntoLevel: 75, xpForNextLevel: 100, xpToNextLevel: 25 };
  const response = { task: { taskId: 'preview-only', title: variant.milestone ? 'Make time for a chapter of your story' : 'Complete your morning study quest', repeatType: 'NONE' },
    rewards: { xp, coins: 7, worldPoints: variant.milestone ? 32 : 0 },
    progression: { ...progression, previous: { level: 1, totalXp: previousXp, xpIntoLevel: previousXp, xpForNextLevel: 100, xpToNextLevel: 100 - previousXp } },
    player: { xp: previousXp + xp, coins: 37, worldPoints: 412 }, time: { date: '2026-12-04' },
    newAchievements: variant.milestone ? [{ achievementId: 'preview-achievement', name: 'First Steps' }] : [] };
  const event = completionEvent(response);
  const element = React.createElement(Panel, { event, frame: completionFrame(event, variant.presentation === undefined
    ? variant.fraction ?? 1 : completionXpProgress(event, variant.presentation)), reducedMotion: variant.presentation === undefined,
    progress: new web.Animated.Value(variant.presentation ?? 1), rewardNames: {}, onDismiss() {}, onAcknowledge() {} });
  web.AppRegistry.registerComponent('VictoryPreview', () => () => element);
  const app = web.AppRegistry.getApplication('VictoryPreview');
  const body = renderToStaticMarkup(app.element);
  const styles = renderToStaticMarkup(app.getStyleElement());
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Evrenthia victory — ${variant.name} local preview</title>${styles}<style>@font-face{font-family:MaterialCommunityIcons;src:url(data:font/ttf;base64,${font})}html,body{margin:0;width:${variant.width}px;height:${variant.height}px;overflow:hidden}body>div{height:100%;display:flex;flex:1}*{box-sizing:border-box}</style></head><body>${body}</body></html>`;
  const materials = load(path.join(root, 'src/theme/fantasyMaterials.ts')).fantasyMaterials;
  const slice = load(path.join(root, 'src/theme/nineSlice.ts')).nineSliceRegions;
  const bezel = load(path.join(root, 'src/components/ui/ButtonSurface.tsx')).buttonBezelPath;
  const paint = `const materials=${JSON.stringify(materials)},slice=${slice.toString()},bezel=${bezel.toString()};
    document.querySelectorAll('[data-preview-material]').forEach(node=>{const m=materials[node.dataset.previewMaterial],b=node.getBoundingClientRect();
      for(const r of slice(b.width,b.height,m)){const clip=document.createElement('div'),img=document.createElement('img'),sx=r.width/r.sw,sy=r.height/r.sh;
        Object.assign(clip.style,{position:'absolute',overflow:'hidden',left:r.x+'px',top:r.y+'px',width:r.width+'px',height:r.height+'px'});
        Object.assign(img.style,{position:'absolute',left:-r.sx*sx+'px',top:-r.sy*sy+'px',width:m.width*sx+'px',height:m.height*sy+'px'});
        img.src=m.source.uri;img.alt='';clip.append(img);node.append(clip)}});
    document.querySelectorAll('[data-preview-bezel]').forEach(node=>{const b=node.getBoundingClientRect();node.querySelectorAll('path').forEach((p,i)=>p.setAttribute('d',bezel(b.width,b.height,i===0?.75:3.5)))});`;
  const diagnostic = scroll => `<script>document.fonts.ready.then(()=>{${paint}const root=document.querySelector('[data-testid="quest-reward-panel"]'),area=document.querySelector('[data-testid="victory-scroll"]'),claim=document.querySelector('[aria-label="Claim Rewards"]'),close=document.querySelector('[aria-label="Dismiss completion feedback"]'),medallion=document.querySelector('[data-testid="victory-medallion"]');if(${scroll})area.scrollTop=area.scrollHeight;const r=root.getBoundingClientRect(),c=claim.getBoundingClientRect(),x=close.getBoundingClientRect(),a=area.getBoundingClientRect(),m=medallion?.getBoundingClientRect();const over=[...root.querySelectorAll('[dir="auto"],[role="button"],[role="progressbar"]')].filter(n=>{const b=n.getBoundingClientRect();return b.width>0&&(b.left<r.left-1||b.right>r.right+1)});document.body.dataset.layoutCheck=JSON.stringify({width:r.width,height:r.height,horizontalOverflowCount:over.length,scrollRange:area.scrollHeight-area.clientHeight,scrollTop:area.scrollTop,claimVisible:c.top>=r.top&&c.bottom<=r.bottom,claimHeight:c.height,closeVisible:x.top>=r.top&&x.bottom<=r.bottom,medallion:m?{width:m.width,height:m.height,centered:Math.abs((m.left+m.right-r.left-r.right)/2)<1,visible:m.top>=a.top&&m.bottom<=a.bottom}:null})})</script>`;
  fs.writeFileSync(path.join(out, variant.name + '.html'), html.replace('</body>', diagnostic(false) + '</body>'));
  fs.writeFileSync(path.join(out, variant.name + '-scrolled.html'), html.replace('</body>', diagnostic(true) + '</body>'));
}
console.log('Rendered actual victory components offline at 320×568, 390×844 and 1.6× text. No native-device result is implied.');
