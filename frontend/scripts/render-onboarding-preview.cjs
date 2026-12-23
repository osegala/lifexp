/* global __dirname */
/* Offline previews of the real onboarding components, with fixture-only auth/state.
 * node scripts/render-onboarding-preview.cjs /absolute/output-dir
 * No API, Cognito, analytics, music, advertising SDK or production configuration runs.
 */
const fs = require('node:fs'), path = require('node:path'), { pathToFileURL } = require('node:url');
const React = require('react'), { renderToStaticMarkup } = require('react-dom/server');
const web = require('react-native-web'), ts = require('typescript');
const root = path.resolve(__dirname, '..');
const out = path.resolve(process.argv[2] || '/private/tmp/evrenthia-onboarding-preview');
fs.mkdirSync(out, { recursive: true });
const fontRoot = path.join(root, 'node_modules/@expo/vector-icons/build/vendor/react-native-vector-icons');
const glyphs = require(path.join(fontRoot, 'glyphmaps/MaterialCommunityIcons.json'));
const iconFont = pathToFileURL(path.join(fontRoot, 'Fonts/MaterialCommunityIcons.ttf')).href;
const variants = [320, 390].flatMap(width => ['welcome', 'goal', 'priorities', 'quests', 'more', 'avatar', 'account', 'verification', 'sync', 'ready']
  .map(stage => ({ name: `${stage}-${width}`, stage, width, height: width === 320 ? 568 : 844, fontScale: 1 })));
variants.push(...['welcome', 'quests', 'more', 'avatar', 'account'].map(stage => ({ name: `${stage}-large-text`, stage, width: 320, height: 568, fontScale: 1.6 })));
variants.push(...[320, 390].map(width => ({ name: `avatar-options-${width}`, stage: 'avatar', width, height: width === 320 ? 568 : 844, fontScale: 1, expanded: true })),
  { name: 'avatar-options-large-text', stage: 'avatar', width: 320, height: 568, fontScale: 1.6, expanded: true });
variants.push(...[320,390].map(width => ({ name: `more-editor-${width}`, stage: 'more', editing: true, width, height: width === 320 ? 568 : 844, fontScale: 1 })),
  { name: 'more-editor-large-text', stage: 'more', editing: true, width: 320, height: 568, fontScale: 1.6 },
  ...[320,390].map(width => ({ name: `avatar-girl-${width}`, stage: 'avatar', bodyType: 'GIRL', width, height: width === 320 ? 568 : 844, fontScale: 1 })));
if (process.env.ONBOARDING_LAYOUT_PREVIEW === '1') {
  const sizes = [{ width:375,height:667,top:20,bottom:0,label:'narrow',fontScale:1 },
    { width:390,height:844,top:59,bottom:34,label:'standard',fontScale:1 },
    { width:430,height:932,top:59,bottom:34,label:'large',fontScale:1 },
    { width:390,height:844,top:59,bottom:34,label:'large-text',fontScale:1.6 },
    { width:320,height:568,top:20,bottom:0,label:'constrained',fontScale:1 }];
  variants.splice(0,variants.length,...sizes.flatMap(size => ['welcome','goal','avatar'].map(stage => ({...size,stage,name:`${stage}-${size.label}`}))),
    ...sizes.map(size=>({...size,stage:'avatar',bodyType:'GIRL',name:`avatar-girl-${size.label}`})),
    ...sizes.slice(0,4).map(size=>({...size,stage:'avatar',expanded:true,name:`avatar-expanded-${size.label}`})));
}
if (process.env.ONBOARDING_STICKY_PREVIEW === '1') {
  const sizes = [{width:375,height:667,top:20,bottom:0,label:'narrow',fontScale:1},
    {width:390,height:844,top:59,bottom:34,label:'standard',fontScale:1},
    {width:390,height:844,top:59,bottom:34,label:'large-text',fontScale:1.6},
    {width:375,height:667,top:20,bottom:0,label:'narrow-large-text',fontScale:1.6},
    {width:320,height:568,top:20,bottom:0,label:'constrained',fontScale:1}];
  variants.splice(0,variants.length,...sizes.flatMap(size => ['BOY','GIRL'].flatMap(bodyType => [false,true].map(expanded =>
    ({...size,bodyType,expanded,stage:'avatar',name:`avatar-${bodyType.toLowerCase()}-${expanded?'expanded':'collapsed'}-${size.label}`})))),
    {width:375,height:367,top:20,bottom:0,fontScale:1,keyboard:true,expanded:true,stage:'avatar',name:'avatar-expanded-keyboard'});
}
if (process.env.EVRENTHIA_TASK_MODAL_PREVIEW === '1') {
  const sizes=[{width:375,height:667,top:20,bottom:0,label:'narrow',fontScale:1},
    {width:390,height:844,top:59,bottom:34,label:'standard',fontScale:1},
    {width:390,height:844,top:59,bottom:34,label:'large-text',fontScale:1.6},
    {width:320,height:568,top:20,bottom:0,label:'constrained',fontScale:1},
    {width:375,height:667,top:20,bottom:0,label:'narrow-large-text',fontScale:1.6}];
  variants.splice(0,variants.length,...sizes.flatMap(size=>[false,true].map(modal=>({...size,stage:'tasks',modal,scheduleOpen:modal,name:`tasks-${modal?'modal':'closed'}-${size.label}`}))),
    {width:375,height:367,top:20,bottom:0,fontScale:1,stage:'tasks',modal:true,scheduleOpen:false,name:'tasks-modal-keyboard'});
}
const captures = [];
for (const variant of variants) {
  const cache = new Map(); let snapshot;
  function imageSource(file) {
    const data = fs.readFileSync(file);
    return { uri: pathToFileURL(file).href, width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  }
  const tags = { default: 'svg', Svg: 'svg', G: 'g', Circle: 'circle', Defs: 'defs', LinearGradient: 'linearGradient',
    RadialGradient: 'radialGradient', Mask: 'mask', Image: 'image', Path: 'path', Rect: 'rect', Stop: 'stop',
    ClipPath: 'clipPath', FeColorMatrix: 'feColorMatrix', FeComposite: 'feComposite', Filter: 'filter', Use: 'use' };
  const svg = { __esModule: true, ...Object.fromEntries(Object.entries(tags).map(([name, tag]) => [name, props => {
    const { accessible, accessibilityElementsHidden, pointerEvents, testID, ...rest } = props;
    if (testID) rest['data-testid'] = testID;
    if (rest.maskType) { rest.style = { ...rest.style, maskType: rest.maskType }; delete rest.maskType; }
    if (tag === 'image' && rest.href?.uri) rest.href = rest.href.uri;
    if (Array.isArray(rest.values)) rest.values = rest.values.join(' ');
    if (tag === 'filter') rest.colorInterpolationFilters = 'linearRGB';
    return React.createElement(tag, rest);
  }])) };
  const native = { ...web, useWindowDimensions: () => ({ ...variant, scale: 1 }),
    Platform: { ...web.Platform, OS: 'ios', select: options => options.ios ?? options.default },
    Image: React.forwardRef(function PreviewImage(props, ref) {
      const source = props.source?.uri?.startsWith('file:') ? { ...props.source,
        uri: 'data:image/png;base64,' + fs.readFileSync(new URL(props.source.uri)).toString('base64') } : props.source;
      return React.createElement(web.Image, { ...props, ref, source });
    }),
    Text: React.forwardRef(function PreviewText(props, ref) {
      const style = web.StyleSheet.flatten(props.style) || {};
      const fontScale = props.allowFontScaling === false ? 1 : variant.fontScale;
      return React.createElement(web.Text, { ...props, ref, style: [props.style, {
        fontFamily: style.fontFamily === 'System' ? 'system-ui, sans-serif' : style.fontFamily,
        ...(style.fontSize ? { fontSize: style.fontSize * fontScale } : {}),
        ...(style.lineHeight ? { lineHeight: style.lineHeight * fontScale } : {}),
      }] });
    }),
    Pressable: React.forwardRef(function PreviewPressable(props,ref) {
      const hit=props.hitSlop, vertical=typeof hit==='number'?hit*2:(hit?.top??0)+(hit?.bottom??0);
      return React.createElement(web.Pressable,{...props,ref,dataSet:{...props.dataSet,previewHitY:vertical}});
    }),
    Modal: ({visible,children}) => visible ? React.createElement(web.View, {testID:'native-modal-preview',role:'dialog',style:[web.StyleSheet.absoluteFill,{zIndex:100}]},children) : null,
    TextInput: React.forwardRef(function PreviewInput(props, ref) {
      return React.createElement(web.TextInput, { ...props, ref,
        style: [props.style, { fontSize: 16 * variant.fontScale, lineHeight: 23 * variant.fontScale }] });
    }),
  };
  const auth = { token: null, user: null, register() { throw new Error('No preview authentication'); } };
  function load(file) {
    if (!path.extname(file)) file += fs.existsSync(file + '.tsx') ? '.tsx' : '.ts';
    if (file.endsWith('.png')) return imageSource(file);
    if (file.endsWith('.json')) return JSON.parse(fs.readFileSync(file, 'utf8'));
    if (cache.has(file)) return cache.get(file);
    const exports = {}; cache.set(file, exports); let editorStateIndex=0;
    const override = process.env.ONBOARDING_PREVIEW_SOURCE && path.join(process.env.ONBOARDING_PREVIEW_SOURCE, path.relative(path.resolve(root,'..'),file));
    const code = ts.transpileModule(fs.readFileSync(override && fs.existsSync(override) ? override : file, 'utf8'), { fileName: file, compilerOptions: {
      module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
    } }).outputText;
    new Function('require', 'exports', '__DEV__', code)(id => {
      if (id === 'react') return file.endsWith('/ButtonSurface.tsx') ? { ...React, useState: () => [{ width: 1, height: 1 }, () => {}] }
        : variant.stage==='tasks' && file.endsWith('/TasksContent.tsx') ? {...React,useState:initial=>React.useState(typeof initial==='boolean'?!!variant.modal:initial)}
        : variant.stage==='tasks' && file.endsWith('/TaskEditor.tsx') ? {...React,useState:initial=>React.useState(editorStateIndex++===8?!!variant.scheduleOpen:initial)}
        : variant.expanded && file.endsWith('/StarterHero.tsx') ? { ...React, useState: initial => React.useState(typeof initial === 'boolean' ? true : initial) }
        : variant.keyboard && file.endsWith('/AdventureFrame.tsx') ? { ...React, useState: initial => React.useState(typeof initial === 'boolean' ? true : initial) } : React;
      if (id === 'react/jsx-runtime') return require(id);
      if (id === 'react-native') return native;
      if (id === 'react-native-svg') return svg;
      if (id === '@react-native-masked-view/masked-view') return { __esModule:true, default: ({maskElement,...props}) => React.createElement(web.View,props) };
      if (id === 'react-native-safe-area-context') return { useSafeAreaInsets: () => ({ top: variant.top ?? 24, bottom: variant.bottom ?? 24, left: 0, right: 0 }) };
      if (id === 'expo-router') return { router: { push() {}, replace() {} } };
      if (id === '@expo/vector-icons/MaterialCommunityIcons') return { __esModule: true, default: ({ name, size, color }) =>
        React.createElement(web.Text, { 'aria-hidden': true, style: { fontFamily: 'MaterialCommunityIcons', fontSize: size, lineHeight: size + 4, color } }, String.fromCodePoint(glyphs[name])) };
      if (id.endsWith('/notifications/useTaskReminder')) return {useTaskReminder:()=>({choice:'NONE',clock:'',save:async()=>{},reset(){}})};
      if (id.endsWith('/context/AuthContext')) return { useAuth: () => auth };
      if (id.endsWith('/context/AdventureContext')) return { useAdventure: () => ({ draft: snapshot, loaded: true, error: null, store: {} }), adventureId: () => 'preview-only' };
      if (id.endsWith('/context/GameFeedbackContext')) return { useInteractionFeedback: () => () => {}, useGameFeedback: () => ({ setupSelection() {} }) };
      if (id.endsWith('/api/client')) return { api: {}, apiError: () => ({ message: 'Preview only' }) };
      if (id.endsWith('/avatar/localAppearance')) return {};
      if (id.endsWith('/cache/playerData')) return {};
      if (id.endsWith('/auth/cognito')) return {};
      if (id.endsWith('/FantasyMaterial')) return { __esModule: true, default: ({ kind, opacity = 1 }) =>
        React.createElement(web.View, { dataSet: { previewMaterial: kind }, 'aria-hidden': true, pointerEvents: 'none', style: [web.StyleSheet.absoluteFill, { opacity }] }) };
      if (id.endsWith('/ButtonSurface')) {
        const real = load(path.resolve(path.dirname(file), id));
        return { ...real, __esModule: true, default: props => React.createElement(web.View, {
          dataSet: { previewBezel: 'true' }, 'aria-hidden': true, pointerEvents: 'none', style: web.StyleSheet.absoluteFill }, React.createElement(real.default, props)) };
      }
      if (id.startsWith('.')) return load(path.resolve(path.dirname(file), id));
      throw new Error('Unexpected offline preview dependency: ' + id);
    }, exports, false);
    return exports;
  }
  const model = load(path.join(root, 'src/onboarding/adventure.ts'));
  snapshot = model.newAdventure('preview-adventure-123456');
  if (variant.bodyType) { snapshot.appearance.bodyType = variant.bodyType; snapshot.appearance.skinColorId = 'skin_14'; snapshot.appearance.hairColorId = 'blonde'; }
  const position = ['welcome', 'goal', 'priorities', 'quests', 'avatar', 'account', 'verification', 'sync', 'ready'].indexOf(variant.stage === 'more' ? 'quests' : variant.stage);
  snapshot.step = variant.stage === 'verification' ? 'account' : variant.stage === 'more' ? 'quests' : variant.stage;
  if (position >= 1) snapshot.goal = 'habits';
  if (position >= 2) snapshot.priorities = ['reading', 'water'];
  if (position >= 3) snapshot.quests = model.recommendQuests(snapshot);
  if (variant.stage === 'more') { snapshot.questBuilderOpen = true; snapshot.quests.push({ id: 'custom-preview', priority: 'other', title: variant.editing ? '' : 'Sketch a little tree', selected: true, repeatType: 'NONE', taskSize: 'QUICK', requestId: 'preview-custom-request' }); }
  if (position >= 4) snapshot.questsConfirmed = true;
  if (position >= 4) snapshot.displayName = 'Rowan Willowvale';
  if (position >= 5) snapshot.heroConfirmed = true;
  if (position >= 6) snapshot.account = { email: 'adventurer@example.test', subject: 'preview-only', verified: false };
  if (position >= 7) { auth.token = 'fixture-only'; auth.user = { id: 'preview-only', onboardingCompleted: false }; }
  if (position >= 8) {
    snapshot.quests.forEach((q, i) => q.serverId = `preview-task-${i}`);
    snapshot.sync = { userId: 'preview-only', avatarSaved: true, finishStarted: true, completed: true, entered: false };
  }
  let Screen;
  if(variant.stage==='tasks') {
    const Content=load(path.join(root,'src/components/TasksContent.tsx')).default,Editor=load(path.join(root,'src/components/TaskEditor.tsx')).default;
    const time={date:'2026-12-07',weekday:'MON',timeZone:'America/New_York'};
    const tasks=[{taskId:'fixture-read',title:'Read a chapter',description:'A small step for today.',taskSize:'NORMAL',repeatType:'NONE',repeatDays:[],active:true,archived:false,completed:false,completedToday:false,isScheduledToday:true,isDueToday:true,xpReward:35,coinReward:5,currentStreak:0,bestStreak:0}];
    const editor=creationModal=>React.createElement(Editor,{tone:'parchment',creationModal,time,disabled:false,onSave:()=>Promise.reject(new Error('Offline preview only'))});
    Screen=function TaskPreview(){ return React.createElement(Content,{data:{time,tasks,summary:{dueToday:1,completedToday:0}},view:'Today',editing:null,loading:false,busy:null,loadError:'',completionError:'',reminderNotice:'',onView(){},onRetry(){},onComplete(){},onEdit(){},onArchive(){},createEditor:editor(),renderCreateEditor:editor,renderEditor:()=>null}); };
  } else Screen=load(path.join(root,'src/components/onboarding/AdventureScreen.tsx')).default;
  web.AppRegistry.registerComponent('OnboardingPreview', () => Screen);
  const app = web.AppRegistry.getApplication('OnboardingPreview');
  const body = renderToStaticMarkup(app.element), css = renderToStaticMarkup(app.getStyleElement());
  const materials = load(path.join(root, 'src/theme/fantasyMaterials.ts')).fantasyMaterials;
  const slice = load(path.join(root, 'src/theme/nineSlice.ts')).nineSliceRegions;
  const bezel = load(path.join(root, 'src/components/ui/ButtonSurface.tsx')).buttonBezelPath;
  const scrollModel = load(path.join(root, 'src/components/onboarding/CharacterOptionsScroll.tsx'));
  const paint = `const materials=${JSON.stringify(materials)},slice=${slice.toString()},bezel=${bezel.toString()};
    document.querySelectorAll('[data-preview-material]').forEach(node=>{const m=materials[node.dataset.previewMaterial],b=node.getBoundingClientRect();
      for(const r of slice(b.width,b.height,m)){const clip=document.createElement('div'),img=document.createElement('img'),sx=r.width/r.sw,sy=r.height/r.sh;
        Object.assign(clip.style,{position:'absolute',overflow:'hidden',left:r.x+'px',top:r.y+'px',width:r.width+'px',height:r.height+'px'});
        Object.assign(img.style,{position:'absolute',left:-r.sx*sx+'px',top:-r.sy*sy+'px',width:m.width*sx+'px',height:m.height*sy+'px'});
        img.src=m.source.uri;img.alt='';clip.append(img);node.append(clip)}});
    document.querySelectorAll('[data-preview-bezel]').forEach(node=>{const b=node.getBoundingClientRect();node.querySelectorAll('path').forEach((p,i)=>p.setAttribute('d',bezel(b.width,b.height,i===0?.75:3.5)))});`;
  const diagnostic = scroll => `<script>document.fonts.ready.then(()=>{${paint}
    const page=document.querySelector('[data-testid="tasks-page"]')||[...document.querySelectorAll('div')].find(n=>getComputedStyle(n).overflowY==='auto');
    const modal=document.querySelector('[data-testid="native-modal-preview"]');
    const area=document.querySelector('[data-testid="quest-create-scroll"]')||document.querySelector('[data-testid="adventure-customization-scroll"]')||document.querySelector('[data-testid="adventure-scroll"]')||page;
    const active=modal||document;
    const previewBefore=document.querySelector('[data-testid=adventure-hero-floor]')?.getBoundingClientRect().toJSON();
    if(area)area.scrollTop=(area.scrollHeight-area.clientHeight)*${scroll};
    // SSR cannot deliver native onLayout/onScroll. Use the production edge
    // calculation with measured DOM bounds for this offline visual adapter.
    const edgeModel=${scrollModel.optionsScrollEdges.toString()},fadePixels=${scrollModel.OPTIONS_EDGE_FADE};
    const measured=area?edgeModel(area.clientHeight,area.scrollHeight,area.scrollTop):{above:false,below:false};
    const above=${!!variant.expanded}&&measured.above,below=${!!variant.expanded}&&measured.below;
    const optionsMask=document.querySelector('[data-testid="character-options-mask"]'),hint=document.querySelector('[data-testid="character-options-hint"]');
    const hintText=below?'More options ↓':above?'↑ Options above':'';
    if(optionsMask)optionsMask.style.maskImage='linear-gradient(to bottom,'+(above?'transparent':'black')+',black '+fadePixels+'px,black calc(100% - '+fadePixels+'px),'+(below?'transparent':'black')+')';
    if(hint)hint.querySelector('[dir=auto]').textContent=hintText;
    const visibleRect=n=>{const r=n.getBoundingClientRect();if(!area?.contains(n))return r;const clip=area.getBoundingClientRect();return {left:Math.max(r.left,clip.left),right:Math.min(r.right,clip.right),top:Math.max(r.top,clip.top),bottom:Math.min(r.bottom,clip.bottom)}};
    const labels=[...active.querySelectorAll('[role=button],[role=checkbox],[role=radio],[role=progressbar],input,[dir=auto]')];
    const overflow=labels.filter(n=>{const r=n.getBoundingClientRect();return r.width>0&&(r.left< -1||r.right>${variant.width}+1)}).map(n=>n.getAttribute('aria-label')||n.textContent);
    const controls=[...active.querySelectorAll('[role=button],input')];
    const overlaps=controls.flatMap((a,i)=>controls.slice(i+1).filter(b=>{if(a.contains(b)||b.contains(a))return false;const x=visibleRect(a),y=visibleRect(b);return Math.min(x.right,y.right)-Math.max(x.left,y.left)>1&&Math.min(x.bottom,y.bottom)-Math.max(x.top,y.top)>1}).map(b=>[a.getAttribute('aria-label'),b.getAttribute('aria-label')]));
    const heroSvg=document.querySelector('[data-testid=adventure-hero-floor] [data-testid=character-sprite-layers]');
    const small=labels.filter(n=>['button','checkbox','radio'].includes(n.getAttribute('role'))&&n.getBoundingClientRect().width>0&&n.getBoundingClientRect().height+Number(n.dataset.previewHitY||0)<44);
    document.body.dataset.layoutCheck=JSON.stringify({stage:${JSON.stringify(variant.stage)},width:${variant.width},fontScale:${variant.fontScale},taskModal:${!!variant.modal},taskRowTop:[...document.querySelectorAll('[role=button]')].find(n=>n.getAttribute('aria-label')==='Complete Read a chapter')?.getBoundingClientRect().top,mainScrollTop:page?.scrollTop,modalBounds:document.querySelector('[data-testid="quest-create-sheet"]')?.getBoundingClientRect().toJSON(),modalVisible:!!modal,horizontalOverflow:overflow,smallTargets:small.map(n=>n.getAttribute('aria-label')),scrollRange:area?area.scrollHeight-area.clientHeight:null,scrollTop:area?.scrollTop,scrollEdges:optionsMask?{above,below,hint:hintText,fadePixels,hintPointerEvents:hint?getComputedStyle(hint).pointerEvents:null,hintHidden:hint?.getAttribute('aria-hidden'),maskContainsPreview:optionsMask.contains(document.querySelector('[data-testid=adventure-hero-floor]'))}:null,optionsBounds:area?.getBoundingClientRect().toJSON(),previewBefore,outerScroller:!!document.querySelector('[data-testid="adventure-scroll"]'),scrollerCount:document.querySelectorAll('[data-testid="adventure-customization-scroll"]').length,fixedCharacter:!!document.querySelector('[data-testid="adventure-character-frame"]'),progress:document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow'), safeTop:${variant.top ?? 24},safeBottom:${variant.bottom ?? 24}, buttons:[...active.querySelectorAll('[role=button]')].map(n=>{const r=n.getBoundingClientRect();return {label:n.getAttribute('aria-label'),top:r.top,bottom:r.bottom,height:r.height,visible:r.top>=${variant.top ?? 24}-1&&r.bottom<=${variant.height-(variant.bottom ?? 24)}+1}}),overlaps,preview:document.querySelector('[data-testid=adventure-hero-floor]')?.getBoundingClientRect().toJSON(),character:heroSvg?{viewBox:heroSvg.getAttribute('viewBox'),aspect:heroSvg.getAttribute('preserveAspectRatio'),bounds:heroSvg.getBoundingClientRect().toJSON()}:null});
  })</script>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Evrenthia ${variant.name} offline preview</title>${css}<style>@font-face{font-family:MaterialCommunityIcons;src:url(${iconFont})}html,body{margin:0;width:${variant.width}px;height:${variant.height}px;overflow:hidden}body>div{height:100%;display:flex;flex:1}*{box-sizing:border-box}</style></head><body>${body}</body></html>`;
  for (const scrolled of (process.env.ONBOARDING_STICKY_PREVIEW === '1' && variant.expanded ? [0,0.5,1] : [0,1])) {
    const name = variant.name + (scrolled === 0.5 ? '-middle' : scrolled ? '-scrolled' : '');
    fs.writeFileSync(path.join(out, name + '.html'), html.replace('</body>', diagnostic(scrolled) + '</body>'));
    captures.push({ name, width: variant.width, height: variant.height });
  }
}
fs.writeFileSync(path.join(out, 'captures.json'), JSON.stringify(captures, null, 2) + '\n');
console.log('Rendered every onboarding stage at narrow/standard widths plus 1.6× text; fixtures only, no network or native-device claim.');
