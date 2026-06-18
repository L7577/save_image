/**
 * Content script — injects a <script> into the MAIN world to intercept
 * Bilibili player's fetch('/x/player/playurl') response.
 * Stores DASH data in window.__mediaDownloaderPlayinfo.
 */
const s = document.createElement('script');
s.textContent = `(function(){
var K='/x/player/playurl',_f=window.fetch;
window.fetch=function(u,i){var url=typeof u==='string'?u:(u&&u.url?u.url:String(u)),p=_f.call(this,u,i);
if(url.indexOf(K)!==-1)p.then(function(r){try{r.clone().json().then(function(d){window.__mediaDownloaderPlayinfo=d}).catch(function(){})}catch(e){}});
return p;};})()`;
function inject(){var e=document.documentElement||document.head||document.body;if(e){e.appendChild(s);s.remove()}}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',inject);else inject();
