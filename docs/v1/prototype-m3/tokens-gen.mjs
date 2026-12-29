import * as m from '@material/material-color-utilities';
const seeds={blue:'#2F6BFF',green:'#1E8E5A',coral:'#E8543F',violet:'#8451E0',teal:'#0E8C9B'};
const roles=['primary','onPrimary','primaryContainer','onPrimaryContainer','secondaryContainer','onSecondaryContainer','tertiary','tertiaryContainer','onTertiaryContainer','surface','onSurface','onSurfaceVariant','surfaceContainerLowest','surfaceContainerLow','surfaceContainer','surfaceContainerHigh','surfaceContainerHighest','outline','outlineVariant','inverseSurface','inverseOnSurface','inversePrimary','error','onError','errorContainer','onErrorContainer'];
const k=s=>s.replace(/[A-Z]/g,c=>'-'+c.toLowerCase());
let out='';
for(const [n,h] of Object.entries(seeds))for(const dark of[false,true]){
 const s=new m.SchemeTonalSpot(m.Hct.fromInt(m.argbFromHex(h)),dark,0);
 out+=`:root[data-theme="${dark?'dark':'light'}"][data-color="${n}"]{`+roles.map(r=>`--${k(r)}:${m.hexFromArgb(s[r])}`).join(';')+'}\n';
}
console.log(out);
