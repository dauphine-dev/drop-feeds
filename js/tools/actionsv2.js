class Actions { /*exported Actions*/
  static get instance() { return (this._instance = this._instance || new this()); }

  constructor() {
  }

  static browserActiononClickedAddListener(callback) {
    browser.browserAction.onClicked.addListener(callback);
  }
}
