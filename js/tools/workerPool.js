/* global browser*/
'use strict';
class WorkerPool { /* exported WorkerPool*/
  constructor(workerUrl, size) {
    this._workerUrl = browser.runtime.getURL(workerUrl);
    this._size = size;
    this._workerList = [];
    this._workList = [];
    this._disposed = false;
    this._workTimeoutMilliseconds = 15000;
  }

  async init_async() {
    for (let i = 0; i < this._size; ++i) {
      this._workerList.push(this._createWorker());
    }
    let self = this;
    this._workerList.push = function () { let result = Array.prototype.push.apply(this, arguments); self._onWorkerListHasChanged_event({ method: 'push', array: result }); return result; };
    this._workList.push = function () { let result = Array.prototype.push.apply(this, arguments); self._onWorkListHasChanged_event({ method: 'push', array: result }); return result; };
  }

  queueWork(workParamArray, onComplete, onError) {
    if (this._disposed) {
      if (onError) { onError(new Error('Worker pool is disposed')); }
      return;
    }
    let work = { paramArray: workParamArray, onComplete: onComplete, onError: onError };
    this._workList.push(work);
  }

  _createWorker() {
    return new Worker(this._workerUrl);
  }

  async _onWorkerListHasChanged_event() {
    this._processWorks();
  }

  async _onWorkListHasChanged_event() {
    this._processWorks();
  }

  dispose() {
    this._disposed = true;
    for (let worker of this._workerList) {
      worker.terminate();
    }
  }

  async _processWorks() {
    if (this._disposed) { return; }
    if (this._workerList.length > 0 && this._workList.length > 0) {
      this._startWork(this._workerList.shift(), this._workList.shift());
    }
  }

  _startWork(worker, work) {
    let completed = false;
    let timeoutId = null;
    const cleanup = () => {
      clearTimeout(timeoutId);
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      worker.removeEventListener('messageerror', onError);
    };
    const finish = (callback, reuseWorker) => {
      if (completed) { return; }
      completed = true;
      cleanup();
      callback();
      if (this._disposed) { return; }
      if (reuseWorker) {
        this._workerList.push(worker);
      } else {
        worker.terminate();
        this._workerList.push(this._createWorker());
      }
    };
    const onMessage = (e) => { finish(() => { work.onComplete(e); }, true); };
    const onError = (e) => {
      finish(() => {
        if (work.onError) { work.onError(e); }
      }, false);
    };
    timeoutId = setTimeout(() => { onError(new Error('Worker task timed out')); }, this._workTimeoutMilliseconds);
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    worker.addEventListener('messageerror', onError);
    try {
      worker.postMessage(work.paramArray);
    } catch (e) {
      onError(e);
    }
  }
}

class WorkerReplace {  /*exported WorkerReplace*/
  constructor(size) {
    this._workerPool =  new WorkerPool('js/workers/wkReplace.js', size);
  }

  async init_async() {
    await this._workerPool.init_async();
  }

  async replace_async(str, regexpOrSubstr, newSubstr) {
    return new Promise((resolve, reject) => {
      this._workerPool.queueWork([str, regexpOrSubstr, newSubstr], (e) => {
        resolve(e.data);
      }, reject);
    });
  }
}
