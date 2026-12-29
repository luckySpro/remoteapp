// 线性图标，统一 1.8 线宽
const P={
 laptop:'<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M1.5 19.5h21"/>',pc:'<rect x="2.5" y="4" width="19" height="12.5" rx="2"/><path d="M8.5 20.5h7M12 16.5v4"/>',server:'<rect x="3.5" y="4" width="17" height="7" rx="2"/><rect x="3.5" y="13" width="17" height="7" rx="2"/><path d="M7.5 7.5h.01M7.5 16.5h.01"/>',
 phone:'<rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M11 18.5h2"/>',devices:'<rect x="2" y="5" width="14" height="10" rx="1.8"/><path d="M1 18.5h11"/><rect x="15" y="9" width="7" height="11" rx="1.8"/>',
 link:'<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',check:'<path d="m4.5 12.5 5 5 10-11"/>',close:'<path d="M6 6l12 12M18 6 6 18"/>',back:'<path d="M20 12H4.5M11 5l-7 7 7 7"/>',
 gear:'<path d="M4 7h9M18.5 7H20M4 17h1.5M11 17h9"/><circle cx="15.7" cy="7" r="2.6"/><circle cx="8.3" cy="17" r="2.6"/>',search:'<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',plus:'<path d="M12 5v14M5 12h14"/>',
 lock:'<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',shield:'<path d="M12 2.8 19.5 6v5.5c0 4.7-3.100 8-7.500 9.700-4.400-1.700-7.500-5-7.500-9.700V6z"/><path d="m8.700 12 2.400 2.400 4.300-4.700"/>',
 eye:'<path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z"/><circle cx="12" cy="12" r="2.700"/>',down:'<path d="M12 4v11M7 10.500l5 5 5-5M5 20h14"/>',screen:'<rect x="2.500" y="4" width="19" height="13" rx="2"/><circle cx="12" cy="10.500" r="2.500"/><path d="M8 20.500h8"/>',
 cursor:'<path d="M5 4l14 6-6 2.500L10.500 19z"/>',keyboard:'<rect x="2" y="6" width="20" height="12" rx="2.500"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8"/>',tools:'<rect x="5" y="4.500" width="14" height="16.500" rx="2.500"/><path d="M9 3h6v3.500H9zM9 12h6M9 16h4"/>',full:'<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',power:'<path d="M12 3v9M6.500 6.500a8 8 0 1 0 11 0"/>',
 min:'<path d="M6 12h12"/>',max:'<rect x="6" y="6" width="12" height="12"/>',
};
const ic=(n,s=18)=>`<svg class="ic" width="${s}" height="${s}" viewBox="0 0 24 24" aria-hidden="true">${P[n]}</svg>`;
