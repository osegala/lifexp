/* global __dirname */
/* Offline, actual-component iOS-like SVG color review; no app/account/API runs.
 * node scripts/render-hair-color-review.cjs /absolute/output-dir
 * Baseline matrices are preserved in tests/fixtures/hair-before.json.
 */
const fs = require('node:fs'), path = require('node:path'), {pathToFileURL} = require('node:url');
const React = require('react'), {renderToStaticMarkup} = require('react-dom/server'), ts = require('typescript');
const root = path.resolve(__dirname, '..'), out = path.resolve(process.argv[2] || '/private/tmp/evrenthia-hair-review');
const baseline = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/hair-before.json'), 'utf8'));
fs.mkdirSync(out, {recursive: true});
let phase = 'after', instance = 0;
const cache = new Map(), tags = {default:'svg', Svg:'svg', ClipPath:'clipPath', Defs:'defs', FeColorMatrix:'feColorMatrix',
  FeComposite:'feComposite', Filter:'filter', G:'g', Image:'image', Path:'path', Rect:'rect', Use:'use'};
const svg = {__esModule: true, ...Object.fromEntries(Object.entries(tags).map(([name, tag]) => [name, props => {
  const {accessible, accessibilityElementsHidden, pointerEvents, ...rest} = props;
  if (tag === 'image') rest.href = rest.href.uri;
  if (Array.isArray(rest.values)) rest.values = rest.values.join(' ');
  if (tag === 'filter') rest.colorInterpolationFilters = 'linearRGB';
  return React.createElement(tag, rest);
}]))};
function load(file) {
  if (!path.extname(file)) file += fs.existsSync(file + '.tsx') ? '.tsx' : '.ts';
  if (file.endsWith('.png')) return {uri:pathToFileURL(file).href};
  if (file.endsWith('.json')) return JSON.parse(fs.readFileSync(file, 'utf8'));
  if (cache.has(file)) return cache.get(file);
  const exports = {}; cache.set(file, exports);
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {fileName:file,
    compilerOptions:{module:ts.ModuleKind.CommonJS, jsx:ts.JsxEmit.ReactJSX, esModuleInterop:true}}).outputText;
  new Function('require', 'exports', '__DEV__', code)(id => {
    if (id === 'react') return {...React, useId:() => `hair-review-${++instance}`};
    if (id === 'react/jsx-runtime') return require(id);
    if (id === 'react-native') return {View:'View', Text:'Text', Image:'Image', Platform:{OS:'ios'}, StyleSheet:{create:x=>x}};
    if (id === 'react-native-svg') return svg;
    if (id === './CharacterSpriteLayers') return {__esModule:true, default:'Layers'};
    if (id === '../avatar/colorize') {
      const current = load(path.join(root, 'src/avatar/colorize.ts'));
      const identity = [1,0,0,0,0,0,1,0,0,0,0,0,1,0,0,0,0,0,1,0];
      return {...current, hairShadingMatrices:(style,space)=>phase==='before'?{shadow:identity,highlight:identity}:current.hairShadingMatrices(style,space),
        avatarTintMatrix:(channel,color,space) => phase === 'before' && channel === 'hair'
          ? baseline.matrices[color] : current.avatarTintMatrix(channel,color,space)};
    }
    if (id.startsWith('.')) return load(path.resolve(path.dirname(file),id));
    throw new Error('Unexpected offline preview dependency: '+id);
  }, exports, false);
  return exports;
}
const appearance = load(path.join(root,'src/avatar/appearance.ts'));
const Avatar = load(path.join(root,'src/components/AvatarRenderer.tsx')).default;
const Layers = load(path.join(root,'src/components/CharacterSpriteLayers.tsx')).default;
const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree?.props ? [tree,...nodes(tree.props.children)] : [];
function portrait(hairId, color, before = false, hatId = null, bodyType = 'BOY') {
  phase = before ? 'before' : 'after';
  const cosmetics = hatId ? [{id:hatId,type:'HAT',imageUrl:hatId}] : [];
  const avatar = Avatar({bodyType,hairId,hairColorId:color.id,skinColorId:'skin_06',cosmetics,hatId,showBackground:false});
  const props = nodes(avatar).find(n=>n.type==='Layers').props;
  const tree = React.cloneElement(Layers(props), {width:128,height:154,viewBox:'280 -80 694 835'});
  return renderToStaticMarkup(tree);
}
function write(name, title, headers, rows) {
  const header = `<div class="label">Color / style</div>${headers.map(h=>`<div class="column">${h}</div>`).join('')}`;
  const body = rows.map(row=>`<div class="label">${row.label}</div>${row.cells.map(c=>`<div class="portrait">${c}</div>`).join('')}`).join('');
  const width = 148+headers.length*132, height = 112+(rows.length+1)*164;
  fs.writeFileSync(path.join(out,name+'.html'),`<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title><style>
  *{box-sizing:border-box}html,body{margin:0;background:#f8f1e3;color:#292c27;font-family:system-ui,sans-serif;width:${width}px}
  h1{font:25px Georgia,serif;margin:18px 16px 8px;color:#2e503d}p{font-size:12px;margin:0 16px 12px;max-width:900px}
  .grid{display:grid;grid-template-columns:148px repeat(${headers.length},132px);grid-auto-rows:164px;border-top:1px solid #d6c6ac}
  .label,.column,.portrait{display:flex;align-items:center;justify-content:center;border-right:1px solid #d6c6ac;border-bottom:1px solid #d6c6ac}
  .label{padding:12px;font-size:13px;font-weight:600;flex-direction:column;gap:8px}.label small{font-weight:400}
  .column{font-size:12px;text-align:center;padding:10px}.portrait{background:#f5e8d0}.portrait svg{display:block}
  </style><h1>${title}</h1><p>Actual shared avatar SVG, original images, iOS-like linearRGB filters. Before/after differ only in hair tone mapping. No native-device result is implied. Head crops are identical between comparisons.</p><div class="grid">${header}${body}</div></html>`);
  return {name,width,height};
}
const representatives = ['windblown-layers','rounded-curls','twin-braids'];
function paletteRows(colors) { return colors.map(color=>({label:`${color.name}<small>${color.id} · ${color.color}</small>`,
  cells:representatives.flatMap(style=>[true,false].map(before=>portrait('avatar-v2/hair/'+style,color,before)))})); }
const headers = representatives.flatMap(style=>['Before','After'].map(label=>`${style}<br>${label}`));
const natural = new Set(['black','brown','blonde','auburn','copper','red']);
const captures = [write('hair-natural-before-after','Natural hair colors — before / after',headers,paletteRows(appearance.HAIR_COLORS.filter(c=>natural.has(c.id)))),
  write('hair-all-colors-before-after','Every supported hair color — before / after',headers,paletteRows(appearance.HAIR_COLORS))];
const configurations = [['black',null],['brown','azure-feather-cap'],['blonde','starlight-hat'],['auburn','celestial-acolyte-hat'],['red',null]];
captures.push(write('hair-styles-hats','All 20 hairstyles — corrected color and hat compatibility',
  configurations.map(([color,hat])=>`${color}<br>${hat??'No hat'}`),appearance.HAIR_STYLE_IDS.map((hairId,index)=>({label:hairId.split('/').at(-1),
    cells:configurations.map(([color,hat])=>portrait(hairId,appearance.HAIR_COLORS.find(c=>c.id===color),false,
      hat?'avatar-v2/hats/'+hat:null,index%2?'GIRL':'BOY'))}))));
fs.writeFileSync(path.join(out,'hair-captures.json'),JSON.stringify(captures,null,2)+'\n');
console.log('Rendered 20 colors on 3 representative styles before/after, and all 20 styles with cap/hood/circlet coverage.');
