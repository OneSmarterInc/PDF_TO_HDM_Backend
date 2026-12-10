import React, {useLayoutEffect, useRef, useState} from 'react';
import {Icon} from './shared.jsx';

const zoomOptions = [25, 50, 75, 100, 125, 150, 175, 200, 225, 250];
const clampZoom = value => Math.min(250, Math.max(25, value));

function ZoomControl({zoom, onZoom}) {
 const [draft, setDraft] = useState(null);
 const [error, setError] = useState(false);
 const [open, setOpen] = useState(false);
 const [active, setActive] = useState(-1);
 const input = useRef(null);
 const optionsMenu = useRef(null);
 const options = ['Fit width', ...zoomOptions.map(value => value + '%')];

 useLayoutEffect(() => {
  const menu = optionsMenu.current;
  const option = menu?.children[active];
  if (!open || !option) return;
  if (option.offsetTop < menu.scrollTop) menu.scrollTop = option.offsetTop;
  else if (option.offsetTop + option.offsetHeight > menu.scrollTop + menu.clientHeight) {
   menu.scrollTop = option.offsetTop + option.offsetHeight - menu.clientHeight;
  }
 }, [active, open]);

 function apply(value) {
  onZoom(value);
  setDraft(null);
  setError(false);
  setOpen(false);
 }
 function commit() {
  if (draft === null) return;
  const value = draft.trim();
  const percent = Number(value.replace(/%$/, ''));
  if (!/^\d+(?:\.\d+)?%?$/.test(value) || percent < 25 || percent > 250) {
   setError(true);
   setDraft(null);
   return;
  }
  apply(percent);
 }
 function select(index) {
  apply(index === 0 ? 100 : zoomOptions[index - 1]);
  input.current.focus();
 }
 function onKeyDown(event) {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
   event.preventDefault();
   setOpen(true);
   setActive(index => Math.max(0, Math.min(options.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1))));
  } else if (event.key === 'Enter') {
   event.preventDefault();
   if (open && active >= 0) select(active);
   else { commit(); setOpen(false); }
  } else if (event.key === 'Escape' && (open || draft !== null || error)) {
   event.stopPropagation();
   setDraft(null);
   setError(false);
   setOpen(false);
  }
 }

 return <div className="pdf-zoom">
  <button type="button" className="viewer-icon" aria-label="Zoom out" title="Zoom out" disabled={zoom <= 25} onClick={() => apply(clampZoom(zoom - 25))}><Icon name="zoom-out" size={16}/></button>
  <div className="pdf-zoom-combo" onBlur={event => {
   if (!event.currentTarget.contains(event.relatedTarget)) { commit(); setOpen(false); }
  }}>
   <input id="source-zoom" ref={input} role="combobox" aria-label="PDF zoom" aria-expanded={open}
    aria-controls="source-zoom-options" aria-activedescendant={open && active >= 0 ? 'source-zoom-option-' + active : undefined}
    aria-invalid={error || undefined} aria-describedby={error ? 'source-zoom-error' : undefined}
    inputMode="decimal" value={draft ?? zoom + '%'} onFocus={event => event.target.select()}
    onChange={event => { setDraft(event.target.value); setError(false); setActive(-1); }}
    onKeyDown={onKeyDown}/>
   <button type="button" className="viewer-icon" aria-label="Zoom presets" title="Zoom presets"
    aria-expanded={open} onClick={() => {setOpen(!open); setActive(-1); input.current.focus();}}><Icon name="chevron-down" size={16}/></button>
   <ul id="source-zoom-options" ref={optionsMenu} role="listbox" aria-label="Zoom presets" hidden={!open}>
    {options.map((label, index) => <li id={'source-zoom-option-' + index} key={label} role="option"
     aria-selected={label === zoom + '%'} data-active={active === index}
     onMouseDown={event => event.preventDefault()} onClick={() => select(index)}>{label}</li>)}
   </ul>
  </div>
  <button type="button" className="viewer-icon" aria-label="Zoom in" title="Zoom in" disabled={zoom >= 250} onClick={() => apply(clampZoom(zoom + 25))}><Icon name="zoom-in" size={16}/></button>
  <button type="button" className="viewer-fit" onClick={() => apply(100)}>Fit width</button>
  <span id="zoom-value" className="visually-hidden">{zoom}%</span>
  {error && <p id="source-zoom-error" role="alert">Enter a zoom between 25% and 250%.</p>}
 </div>;
}

function centerMarker(area,marker){
 const bounds=area.getBoundingClientRect();
 const region=marker.getBoundingClientRect();
 area.scrollTo({
  left:area.scrollLeft+region.left-bounds.left+(region.width-area.clientWidth)/2,
  top:area.scrollTop+region.top-bounds.top+(region.height-area.clientHeight)/2,
 });
}

export default function PdfViewer({doc, sourceIndex, selection, open, mobileSource, onClose, onPage, onBackToFields, resizeRevision}) {
 const [zoom, setZoom] = useState(100);
 const [loadedPage, setLoadedPage] = useState(null);
 const [failedPage, setFailedPage] = useState(null);
 const scrollArea = useRef(null);
 const marker = useRef(null);
 const appliedFocus = useRef(null);
 const lastResize = useRef(resizeRevision);
 const focusTarget = useRef(null);
 const page = doc.pages[sourceIndex];
 const field = selection?.page === sourceIndex ? selection : null;
 const box = field?.box;
 const sourceUrl = `/api/documents/${doc.id}/page-${page?.number}.png`;

 useLayoutEffect(() => {
  if (!box || !open || loadedPage !== sourceUrl || !marker.current || appliedFocus.current === selection) return;
  const area = scrollArea.current;
  const style = getComputedStyle(area);
  const horizontalPadding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
  const verticalPadding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  const availableHeight = area.clientHeight - verticalPadding;
  const baseWidth = area.clientWidth - horizontalPadding;
  if (baseWidth <= 0 || availableHeight <= 0) return;
  const widthFraction = (box.x1 - box.x0) / page.width;
  const heightFraction = (box.y1 - box.y0) / page.height;
  const preferred = widthFraction <= 0.3 && heightFraction <= 0.07 ? 175 : 150;
  const fitWidth = 90 / widthFraction;
  const fitHeight = 80 * availableHeight / (baseWidth * page.height / page.width * heightFraction);
  if (focusTarget.current?.selection !== selection) {
   focusTarget.current = {selection, zoom:clampZoom(Math.floor(Math.min(preferred, fitWidth, fitHeight)))};
  }
  const target = focusTarget.current.zoom;
  if (target !== zoom) {
   setZoom(target);
   return;
  }
  centerMarker(area,marker.current);
  appliedFocus.current = selection;
 }, [box, loadedPage, mobileSource, open, page, selection, sourceUrl, zoom]);

 useLayoutEffect(()=>{
  if(lastResize.current===resizeRevision)return;
  lastResize.current=resizeRevision;
  if(box&&open&&loadedPage===sourceUrl&&appliedFocus.current===selection&&marker.current){
   centerMarker(scrollArea.current,marker.current);
  }
 },[resizeRevision,box,loadedPage,open,selection,sourceUrl]);

 function applyZoom(value) {
  appliedFocus.current = selection;
  setZoom(value);
  if (value === 100 && scrollArea.current) scrollArea.current.scrollLeft = 0;
 }

 if (!page) return null;
 return <section id="source-panel" aria-label="Original PDF" hidden={!open}>
  <div className="pdf-viewer-toolbar">
   <div className="source-heading"><h3>Original PDF</h3><button type="button" id="source-close" className="viewer-icon" aria-label="Close original preview" onClick={onClose}>×</button></div>
   <div className="pdf-viewer-controls">
    <div className="pdf-page-controls">
     <button type="button" className="viewer-icon" title="Previous PDF page" aria-label="Previous PDF page" disabled={!sourceIndex} onClick={() => onPage(sourceIndex - 1)}><Icon name="chevron-left" size={16}/></button>
     <select id="source-select" aria-label="Original page" value={sourceIndex} onChange={event => onPage(Number(event.target.value))}>
      {doc.pages.map((item, index) => <option value={index} key={item.number}>Page {item.number} of {doc.pages.length}</option>)}
     </select>
     <button type="button" className="viewer-icon" title="Next PDF page" aria-label="Next PDF page" disabled={sourceIndex >= doc.pages.length - 1} onClick={() => onPage(sourceIndex + 1)}><Icon name="chevron-right" size={16}/></button>
    </div>
    <ZoomControl zoom={zoom} onZoom={applyZoom}/>
    <a id="original-link" className="action-button" href={`/api/documents/${doc.id}/original.pdf#page=${page.number}`} target="_blank" rel="noopener"><Icon name="external-link" size={16}/>Open full PDF</a>
   </div>
   <p className="pdf-source-status" role="status">{field ? `Page ${page.number} · ${field.label}${box ? '' : ' · Exact location unavailable'}` : 'Select a field to find it in the original.'}</p>
   {field && <button type="button" className="review-mobile-back" onClick={onBackToFields}>Back to selected field</button>}
  </div>
  <div className="pdf-scroller" ref={scrollArea}>
   {failedPage === sourceUrl && <p role="status">Preview unavailable. Use Open full PDF to view this page.</p>}
   <div className="source-image" style={{width: zoom + '%'}}>
    <img id="source-image" key={sourceUrl} src={sourceUrl} width={page.width} height={page.height} alt={`Original page ${page.number}`}
     onLoad={() => setLoadedPage(sourceUrl)} onError={() => setFailedPage(sourceUrl)}/>
    <div id="source-marker" ref={marker} hidden={!box || failedPage === sourceUrl} style={box ? {
     left: box.x0 / page.width * 100 + '%', top: box.y0 / page.height * 100 + '%',
     width: (box.x1 - box.x0) / page.width * 100 + '%', height: (box.y1 - box.y0) / page.height * 100 + '%',
    } : undefined}/>
   </div>
  </div>
 </section>;
}
