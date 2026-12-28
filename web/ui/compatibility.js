// 旧 WebView / 旧 Safari 兼容：缺少 Blob.arrayBuffer()/text() 时用 FileReader 补齐（否则选文件后“文件读取失败”）
(function () {
  function read(b, how) { return new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; r[how](b); }); }
  if (window.Blob && !Blob.prototype.arrayBuffer) Blob.prototype.arrayBuffer = function () { return read(this, 'readAsArrayBuffer'); };
  if (window.Blob && !Blob.prototype.text) Blob.prototype.text = function () { return read(this, 'readAsText'); };
})();
