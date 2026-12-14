/*global browser DefaultValues FeedsTopMenu FeedsStatusBar feedStatus BrowserManager Feed Listener ListenerProviders ItemsLayout LocalStorageManager ErrorHandler FeedUpdateLockManager*/
'use strict';
const customPattern = 'www.youtube.com/feeds/videos.xml?channel_id=';

class FeedManager { /*exported FeedManager*/
  static get instance() { return (this._instance = this._instance || new this()); }

  constructor() {
    this._updatedFeeds = 0;
    this._asynchronousFeedChecking = DefaultValues.asynchronousFeedChecking;
    this._showFeedUpdatePopup = DefaultValues.showFeedUpdatePopup;
    this._renderFeed = DefaultValues.renderFeeds;
    this._feedProcessingInProgress = false;
    this._feedCustomProcessingInProgress = false;
    this._feedsToProcessList = [];
    this._feedsToProcessCounter = 0;
    this._unifiedChannelTitle = '';
    this._unifiedFeedItems = [];
    this._itemList = [];
    this._autoUpdateInterval = undefined;
    this._automaticUpdatesOnStartDone = false;
    this._automaticUpdatesOnStart = DefaultValues.automaticFeedUpdatesOnStart;
    this._automaticUpdatesEnabled = DefaultValues.automaticFeedUpdates;
    this._automaticUpdatesMilliseconds = DefaultValues.automaticFeedUpdateMinutes * 60000;
    this._removeExtraData = DefaultValues.removeExtraData;
    this._checkingFeeds = false;
    this._feedProcessingErrors = 0;
    this._customMode = false;
    this._customMilliseconds = 999999999999;
    this._customAutoUpdateInterval = undefined;
    this._customAutoUpdateGeneration = 0;
    this._customFeedsToProcessList = [];
    this._customFeedsProcessedList = [];
    this._customPreparingList = false;
    this._syncThreshold = DefaultValues.syncThreshold;

    Listener.instance.subscribe(ListenerProviders.localStorage, 'asynchronousFeedChecking', (v) => { this._setAsynchronousFeedChecking_sbscrb(v); }, true);
    Listener.instance.subscribe(ListenerProviders.localStorage, 'showFeedUpdatePopup', (v) => { this._setShowFeedUpdatePopup_sbscrb(v); }, true);
    Listener.instance.subscribe(ListenerProviders.localStorage, 'renderFeeds', (v) => { this._setRenderFeeds_sbscrb(v); }, true);

    Listener.instance.subscribe(ListenerProviders.localStorage, 'automaticFeedUpdateMinutes', (v) => { this._setAutomaticUpdatesMilliseconds_sbscrb(v); }, true);
    Listener.instance.subscribe(ListenerProviders.localStorage, 'automaticFeedUpdatesOnStart', (v) => { this._setAutomaticUpdatesOnStar_sbscrb(v); }, true);
    Listener.instance.subscribe(ListenerProviders.localStorage, 'automaticFeedUpdates', (v) => { this._setAutomaticUpdatesEnabled_sbscrb(v); }, true);
    Listener.instance.subscribe(ListenerProviders.localStorage, 'removeExtraData', (v) => { this._setRemoveExtraData_sbscrb(v); }, true);
    Listener.instance.subscribe(ListenerProviders.localStorage, 'syncThreshold', (v) => { this._setSyncThreshold_sbscrb(v); }, true);

    // Initialize Lock Manager
    this._lockManager = FeedUpdateLockManager.instance;
    this._feedUpdateLockSubscription = null;

  }

  async init_async() {
    setTimeout(() => this.initCustomMode(), 500);
  }

  async initCustomMode() {
    this._customMode = await LocalStorageManager.getValue_async('customMode', false);
    this._customMilliseconds = await LocalStorageManager.getValue_async('customMilliseconds', false);
    Listener.instance.subscribe(ListenerProviders.localStorage, 'customMode', (v) => { this._setCustomMode_sbscrb(v); }, true);
    Listener.instance.subscribe(ListenerProviders.localStorage, 'customMilliseconds', (v) => { this._setCustomMilliseconds_sbscrb(v); }, true);
    Listener.instance.subscribe(ListenerProviders.localStorage, 'reloadTreeView', (v) => { this._customReload_sbscrb(v); }, false);
    await LocalStorageManager.setValue_async('customMode', this._customMode);
    await LocalStorageManager.setValue_async('customMilliseconds', this._customMilliseconds);

  }

  get checkingFeeds() {
    return this._checkingFeeds;
  }

  get removeExtraData() {
    return this._removeExtraData;
  }

  async delete(feedId) {
    await Feed.delete_async(feedId);
  }

  async checkFeeds_async(folderId, resetAutoUpdateInterval, skipOncustomMode, isManualUpdate = false) {
    if (this._feedProcessingInProgress) { return; }

    // Try to acquire lock
    const lockAcquired = await this._acquireLock_async();
    if (!lockAcquired) {
      if (isManualUpdate) {
        this._scheduleManualUpdateRetry_async(folderId, resetAutoUpdateInterval, skipOncustomMode);
      }
      return;
    }

    this._checkingFeeds = true;
    FeedsTopMenu.instance.animateCheckFeedButton(false);
    if (resetAutoUpdateInterval) { this._resetAutoUpdateInterval(); }
    await this._preparingListOfFeedsToProcess_async(folderId, '.feedRead, .feedError', browser.i18n.getMessage('sbChecking'), skipOncustomMode, !isManualUpdate);
    await this._processFeedsFromList(folderId, FeedManager._feedsUpdate_async, this._syncThreshold);
  }

  async openOneFeedToTabById_async(feedId, openNewTabForce, openNewTabBackGroundForce) {
    let feed = await Feed.new(feedId);
    this._itemList = [];
    let isSingle = true; let displayItems = true; let folderTitle = null;
    await FeedManager._openOneFeedToTab_async(feed, isSingle, openNewTabForce, displayItems, folderTitle, openNewTabBackGroundForce);
  }

  async openAllUpdatedFeeds_async(folderId) {
    if (this._feedProcessingInProgress) { return; }
    let showErrorsAsUnread = await LocalStorageManager.getValue_async('showErrorsAsUnread', DefaultValues.showErrorsAsUnread);
    let querySelectorString = (showErrorsAsUnread ? '.feedUnread, .feedError' : '.feedUnread');
    await this._preparingListOfFeedsToProcess_async(folderId, querySelectorString, browser.i18n.getMessage('sbOpening'));
    await this._processFeedsFromList(folderId, FeedManager._openOneFeedToTab_async, this._syncThreshold);
  }

  async openAsUnifiedFeed_async(folderId) {
    if (this._feedProcessingInProgress) { return; }
    await this._preparingListOfFeedsToProcess_async(folderId, '.feedUnread', browser.i18n.getMessage('sbOpening'));
    this._unifiedChannelTitle = (await browser.bookmarks.getSubTree(folderId.substring(3)))[0].title;
    await this._processFeedsFromList(folderId, FeedManager._unifyingThenOpenProcessedFeedsInner_async);
  }


  async updateFeedTitle_async(feedId) {
    let feed = await Feed.new(feedId);
    await feed.updateTitle_async();
    feed.updateUiTitle();
  }

  async _preparingListOfFeedsToProcess_async(folderId, querySelector, action, skipOncustomMode, isAutoUpdate = false) {
    this._feedProcessingInProgress = true;
    try {
      this._updatedFeeds = 0;
      FeedsStatusBar.instance.workInProgress = true;
      this._feedsToProcessList = [];
      this._itemList = [];
      let rootElement = document.getElementById(folderId);
      let feedElementList = rootElement.querySelectorAll(querySelector);
      const folderEvalCache = new Map();
      const foldersToUpdate = new Map();
      const now = Date.now();
      for (let i = 0; i < feedElementList.length; i++) {
        let feed = null;
        try {
          let feedElement = feedElementList[i];
          if (isAutoUpdate) {
            let skip = await this._shouldSkipFeedForAutoUpdate_async(feedElement, folderEvalCache, foldersToUpdate, now);
            if (skip) { continue; }
          }
          let feedId = feedElement.getAttribute('id');
          feed = await Feed.new(feedId);
          if (skipOncustomMode && this._customMode && feed.url.includes(customPattern)) { continue; }
          let statusText = (this._asynchronousFeedChecking ? action : browser.i18n.getMessage('sbPreparing')) + ': ' + feed.title;
          FeedsStatusBar.instance.setText(statusText);
          this._feedsToProcessList.push(feed);
        }
        catch (e) {
          /*eslint-disable no-console*/
          console.error(e);
          /*eslint-enable no-console*/
        }
      }
      if (isAutoUpdate && foldersToUpdate.size > 0) {
        await this._commitFolderAutoRefreshTimestamps_async(foldersToUpdate, now);
      }
    }
    catch (e) {
      // If preparation itself blew up, make sure we don't leave the lock held.
      ErrorHandler.logError('FeedManager._preparingListOfFeedsToProcess_async', e);
      await this._processFeedsFinished();
    }
  }

  async _shouldSkipFeedForAutoUpdate_async(feedElement, folderEvalCache, foldersToUpdate, now) {
    let parent = feedElement.parentElement;
    while (parent) {
      if (parent.classList && parent.classList.contains('folder') && parent.id && parent.id.startsWith('dv-')) {
        let bookmarkId = parent.id.substring(3);
        let state = folderEvalCache.get(bookmarkId);
        if (!state) {
          state = await this._evaluateFolderAutoRefresh_async(bookmarkId, now);
          folderEvalCache.set(bookmarkId, state);
          if (state.hasPolicy && !state.skip) {
            foldersToUpdate.set(bookmarkId, state);
          }
        }
        if (state.skip) {
          return true;
        }
      }
      parent = parent.parentElement;
    }
    return false;
  }

  async _evaluateFolderAutoRefresh_async(bookmarkId, now) {
    let storageKey = 'cb-' + bookmarkId;
    let storedFolder = await LocalStorageManager.getValue_async(storageKey, null);
    let minSec = (storedFolder && typeof storedFolder.minAutoRefreshSeconds === 'number') ? storedFolder.minAutoRefreshSeconds : 0;
    if (!(minSec > 0)) {
      return { hasPolicy: false, skip: false, storageKey, storedFolder };
    }
    let lastAuto = (storedFolder && typeof storedFolder.lastAutoRefresh === 'number') ? storedFolder.lastAutoRefresh : 0;
    let skip = (now - lastAuto) < (minSec * 1000);
    return { hasPolicy: true, skip, storageKey, storedFolder };
  }

  async _commitFolderAutoRefreshTimestamps_async(foldersToUpdate, now) {
    for (let state of foldersToUpdate.values()) {
      let storedFolder = state.storedFolder;
      if (!storedFolder || typeof storedFolder !== 'object') {
        storedFolder = DefaultValues.getStoredFolder(state.storageKey);
      }
      storedFolder.lastAutoRefresh = now;
      await LocalStorageManager.setValue_async(state.storageKey, storedFolder);
    }
  }

  async _processFeedsFromList(folderId, action, syncThreshold) {
    let folderTitle = '';
    this._feedsTotalCount = this._feedsToProcessList.length;
    this._feedsToProcessCounter = this._feedsTotalCount;
    let openNewTabForce = true;
    let elFolderLabel = document.getElementById('lbl-' + folderId.substring(3));
    if (elFolderLabel) { folderTitle = elFolderLabel.textContent; }
    let i = 0;
    if (!syncThreshold) { syncThreshold = 0; }

    try {
      // Process all feeds with proper async tracking using Promise.all() for concurrent operations
      const promises = [];
      while (this._feedsToProcessList.length > 0) {
        let feed = this._feedsToProcessList.shift();

        if (!this._asynchronousFeedChecking || i < syncThreshold) {
          await action(feed, false, openNewTabForce, true, folderTitle);
          i++;
        } else {
          // Collect async promises; Promise.all below waits for all to settle.
          // allSettled — we don't want one rejection to short-circuit others.
          const promise = action(feed, false, openNewTabForce, true, folderTitle);
          promises.push(promise);
        }
      }

      if (promises.length > 0) {
        await Promise.allSettled(promises);
      }
    }
    finally {
      // Safety net: if the list was empty, or if any action path failed to
      // decrement the counter to 0, make sure the lock is released and
      // status bar is cleared. _processFeedsFinished is idempotent.
      await this._processFeedsFinished();
    }
  }

  async _processFeedsFinished() {
    if (!this._feedProcessingInProgress) { return; }
    this._feedProcessingInProgress = false;
    FeedsStatusBar.instance.setText('');
    this._checkingFeeds = false;
    FeedsTopMenu.instance.animateCheckFeedButton(false);
    FeedsStatusBar.instance.workInProgress = false;
    this._feedProcessingErrors = 0;

    // Release lock after feed processing is finished
    await this._releaseLock();
  }

  static async _feedsUpdate_async(feed, isCustom) {
    let self = FeedManager.instance;
    try {
      if (!isCustom) { self._statusMessageBeforeCheck(feed); }
      //if (feed.url.includes(customPattern)) { console.log('checking:', feed._storedFeed.title, '-', feed.url); }
      await feed.update_async();
      if (!isCustom) { self._statusMessageAfterCheck(feed); }
      await feed.updateUiStatus_async();
      if (feed.status == feedStatus.UPDATED) {
        self._updatedFeeds++;
      }
    } catch (e) {
      await feed.setStatus_async(feedStatus.ERROR);
      await feed.updateUiStatus_async();
      /*eslint-disable no-console*/
      console.error(e);
      /*eslint-enable no-console*/
    } finally {
      if (!isCustom) {
        const remaining = --self._feedsToProcessCounter;
        if (remaining === 0) {
          await self._displayUpdatedFeedsNotification_async();
          await self._processFeedsFinished();
        } else if (self._asynchronousFeedChecking && self._feedsTotalCount) {
          // Replace the lingering prep-phase title with live progress so the
          // status bar doesn't look frozen on the last prepared feed's name.
          const done = self._feedsTotalCount - remaining;
          const title = (feed && feed.title) ? feed.title : '';
          FeedsStatusBar.instance.setText(browser.i18n.getMessage('sbChecking') + (title ? ' : ' + title : ''));
        }
      }
    }
  }

  static async _openOneFeedToTab_async(feed, isSingle, openNewTabForce, displayItems, folderTitle, openNewTabBackGroundForce) {
    let self = FeedManager.instance;
    try {
      let loadingMessage = browser.i18n.getMessage('sbLoading') + ' ' + feed.title;
      FeedsStatusBar.instance.setText(loadingMessage);
      await feed.update_async();
      let feedHtmlUrl = await feed.getDocUrl_async();
      self._itemList.push(... (await feed.getInfo_async()).itemList);
      let isUnified = false;
      await self._displayItems_async(displayItems, isSingle, isUnified, feed, folderTitle);
      FeedsStatusBar.instance.setText(loadingMessage);
      await self._openTabFeed_async(feedHtmlUrl, openNewTabForce, openNewTabBackGroundForce);
      FeedsStatusBar.instance.setText(loadingMessage);
      await feed.setStatus_async(feedStatus.OLD);
      FeedsStatusBar.instance.setText(loadingMessage);
      await feed.updateUiStatus_async();
      // When batch-opening (isSingle=false) show "Loading next feed..." between
      // feeds. For a single-click open we just clear the status bar after the
      // brief "loaded" message — "Loading next feed..." is misleading there.
      const afterTimeoutText = isSingle ? '' : browser.i18n.getMessage('sbLoadingNextFeed');
      FeedsStatusBar.instance.setTextWithTimeOut(feed.title + ' ' + browser.i18n.getMessage('sbLoaded') + ' ', afterTimeoutText, 2000);
    } catch (e) {
      await feed.setStatus_async(feedStatus.ERROR);
      await feed.updateUiStatus_async();
      /*eslint-disable no-console*/
      console.error(e, '\n', e.stack);
      /*eslint-enable no-console*/
    }
    finally {
      // Only batch-mode shares the counter with _feedsUpdate_async. A
      // single-click open must not touch it or it corrupts the progress
      // display of a concurrent/prior refresh (e.g. "checking 197/196" and
      // status bar stuck on "Loading next feed...").
      if (!isSingle) {
        if (--self._feedsToProcessCounter <= 0) {
          await self._processFeedsFinished();
        }
      }
    }
  }

  static async _unifyingThenOpenProcessedFeedsInner_async(feed, isSingle, openNewTabForce, displayItems, folderTitle) {
    let self = FeedManager.instance;
    try {
      FeedsStatusBar.instance.setText(browser.i18n.getMessage('sbMerging') + ' ' + feed.title);
      await feed.update_async();
      self._unifiedFeedItems.push(...(await feed.getInfo_async()).itemList);
      await feed.setStatus_async(feedStatus.OLD);
      await feed.updateUiStatus_async();
      FeedsStatusBar.instance.setText(browser.i18n.getMessage('sbComputingUnifiedView'));
    } catch (e) {
      await feed.setStatus_async(feedStatus.ERROR);
      await feed.updateUiStatus_async();
      /*eslint-disable no-console*/
      console.error(e);
      /*eslint-enable no-console*/
    } finally {
      if (--self._feedsToProcessCounter == 0) {
        let unifiedDocUrl = await self._getUnifiedDocUrl_async();
        let openNewTabForce = false;
        let isUnified = true; let feedNull = null;
        await self._displayItems_async(true, isSingle, isUnified, feedNull, folderTitle);
        await self._openTabFeed_async(unifiedDocUrl, openNewTabForce);
        self._unifiedChannelTitle = '';
        await self._processFeedsFinished();
      }
    }
  }

  async _displayItems_async(displayItems, isSingle, isUnified, feed, folderTitle) {
    if (displayItems) {
      let title = isUnified ? folderTitle : isSingle ? feed.title : folderTitle;
      let titleLink = isSingle ? (await feed.getInfo_async()).channel.link : 'about:blank';
      let itemList = isUnified ? this._unifiedFeedItems : this._itemList;
      await ItemsLayout.instance.displayItems_async(title, titleLink, itemList);
    }
  }

  async _openTabFeed_async(feedHtmlUrl, openNewTabForce, openNewTabBackGroundForce) {
    if (this._renderFeed) {
      await BrowserManager.instance.openTab_async(feedHtmlUrl, openNewTabForce, openNewTabBackGroundForce);
    }
  }

  _statusMessageBeforeCheck(feed) {
    if (!this._asynchronousFeedChecking) {
      FeedsStatusBar.instance.setText(browser.i18n.getMessage('sbChecking') + ': ' + feed.title);
    }
  }

  _statusMessageAfterCheck(feed) {
    if (feed.status == feedStatus.ERROR) {
      FeedsStatusBar.instance.setText(feed.title + ' : ' + feed.error);
    } else {
      if (this._asynchronousFeedChecking) {
        FeedsStatusBar.instance.setTextWithTimeOut(feed.title + ' : ' + browser.i18n.getMessage('sbReceived'), browser.i18n.getMessage('sbWaitingNextFeed'), 2000);
      }
    }
  }

  async _getUnifiedDocUrl_async() {
    /*
    let unifiedFeedHtml = await FeedRenderer.feedItemsListToUnifiedHtml_async(this._unifiedFeedItems, this._unifiedChannelTitle);
    let unifiedFeedBlob = new Blob([unifiedFeedHtml]);
    let unifiedFeedHtmlUrl = URL.createObjectURL(unifiedFeedBlob);
    */
    let unifiedFeedHtmlUrl = await Feed.getUnifiedDocUrl_async(this._unifiedFeedItems, this._unifiedChannelTitle);
    return unifiedFeedHtmlUrl;

  }

  async markAllFeedsAsRead_async(folderId) {
    let feedElementList = document.getElementById(folderId).querySelectorAll('.feedUnread, .feedError');
    for (let i = 0; i < feedElementList.length; i++) {
      let feedElement = feedElementList[i];
      this.markFeedAsRead_async(feedElement);
    }
  }

  async markFeedAsRead_async(feedElement) {
    let feedId = feedElement.getAttribute('id');
    let feed = await Feed.new(feedId);
    await feed.setStatus_async(feedStatus.OLD);
  }

  async markFeedAsReadById_async(feedId) {
    let feed = await Feed.new(feedId);
    await feed.setStatus_async(feedStatus.OLD);
  }

  async markAllFeedsAsUpdated_async(folderId) {
    let feedElementList = document.getElementById(folderId).querySelectorAll('.feedRead, .feedError');
    for (let i = 0; i < feedElementList.length; i++) {
      let feedElement = feedElementList[i];
      this.markFeedAsUpdated_async(feedElement);
    }
  }

  _setAsynchronousFeedChecking_sbscrb(value) {
    this._asynchronousFeedChecking = value;
  }

  _setShowFeedUpdatePopup_sbscrb(value) {
    this._showFeedUpdatePopup = value;
  }

  async markFeedAsUpdated_async(feedElement) {
    let feedId = feedElement.getAttribute('id');
    let feed = await Feed.new(feedId);
    await feed.setStatus_async(feedStatus.UPDATED);
  }

  async markFeedAsUpdatedById_async(feedId) {
    let feed = await Feed.new(feedId);
    await feed.setStatus_async(feedStatus.UPDATED);
  }

  async _displayUpdatedFeedsNotification_async() {
    if (this._showFeedUpdatePopup) {
      if (this._updatedFeeds > 1) {
        BrowserManager.displayNotification(this._updatedFeeds + ' ' + browser.i18n.getMessage('sbFeedsUpdated'));
      }
      else if (this._updatedFeeds == 1) {
        BrowserManager.displayNotification(browser.i18n.getMessage('sbOneFeedUpdated'));
      }
      else {
        let dontShowPopupIfZeroFeedUpdated = await LocalStorageManager.getValue_async('dontShowFeedUpdatePopupIfZeroFeed', DefaultValues.dontShowFeedUpdatePopupIfZeroFeed);
        if (this._updatedFeeds == 0 && !dontShowPopupIfZeroFeedUpdated) {
          BrowserManager.displayNotification(browser.i18n.getMessage('sbNoFeedHasBeenUpdated'));
        }
      }
    }
    this._updatedFeeds = 0;
  }

  _setRenderFeeds_sbscrb(value) {
    this._renderFeed = value;
  }

  async _automaticFeedUpdate_async() {
    if (!this._automaticUpdatesEnabled) { return; }
    try {
      await LocalStorageManager.setValue_async('lastAutoUpdate', Date.now());
      await FeedManager.instance.checkFeeds_async('feedsContentPanel', false, true, false);
    }
    catch (e) {
      /*eslint-disable no-console*/
      console.error(e);
      /*eslint-enable no-console*/
    }
  }

  async _setAutomaticUpdatesEnabled_sbscrb(value) {
    this._automaticUpdatesEnabled = value;
    await this._setAutoUpdateInterval_async();
  }

  async _setAutomaticUpdatesOnStar_sbscrb(value) {
    this._automaticUpdatesOnStart = value;
  }

  async _setAutomaticUpdatesMilliseconds_sbscrb(value) {
    let newValueMilliseconds = Math.max(value, 5) * 60000;
    if (this._automaticUpdatesMilliseconds != newValueMilliseconds) {
      this._automaticUpdatesMilliseconds = newValueMilliseconds;
      await this._setAutoUpdateInterval_async();
    }
  }

  async _setRemoveExtraData_sbscrb(value) {
    this._removeExtraData = value;
  }

  _setSyncThreshold_sbscrb(value) {
    this._syncThreshold = value;
  }

  async _resetAutoUpdateInterval() {
    clearInterval(this._autoUpdateInterval);
    this._autoUpdateInterval = setInterval(() => { this._automaticFeedUpdate_async(); }, this._automaticUpdatesMilliseconds);
  }

  async _setAutoUpdateInterval_async() {
    if (this._autoUpdateInterval) {
      clearInterval(this._autoUpdateInterval);
    }
    if (this._automaticUpdatesEnabled && this._automaticUpdatesMilliseconds) {
      let browserAlreadyOpen = ((await browser.windows.getAll({ populate: false, windowTypes: ['normal'] })).length >= 2);
      if (!browserAlreadyOpen && !this._automaticUpdatesOnStartDone) {
        this._automaticUpdatesOnStartDone = true;
        await this._doAutomaticUpdatesOnStart_async();
      }
      else {
        this._autoUpdateInterval = setInterval(() => { this._automaticFeedUpdate_async(); }, this._automaticUpdatesMilliseconds);
      }
      this._automaticUpdatesOnStartDone = true;
    }
  }

  async _doAutomaticUpdatesOnStart_async() {
    let lastAutoUpdate = await LocalStorageManager.getValue_async('lastAutoUpdate', new Date(0).getTime());
    let diff = Date.now() - lastAutoUpdate;
    if (diff >= this._automaticUpdatesMilliseconds || this._automaticUpdatesOnStart) {
      this._start1stAutoUpdate();
    }
    else {
      let delay = this._automaticUpdatesMilliseconds - diff;
      setTimeout(() => { this._start1stAutoUpdate(); }, delay);
    }
  }

  _start1stAutoUpdate() {
    this._automaticFeedUpdate_async();
    this._autoUpdateInterval = setInterval(() => { this._automaticFeedUpdate_async(); }, this._automaticUpdatesMilliseconds);
  }

  async _acquireLock_async() {
    return await this._lockManager.acquireLock_async();
  }

  async _releaseLock() {
    await this._lockManager.releaseLock_async();
  }

  _scheduleManualUpdateRetry_async(folderId, resetAutoUpdateInterval, skipOncustomMode) {
    const maxRetries = 6;
    let retryCount = 0;
    const checkLockAndRetry = async () => {
      try {
        const lockAcquired = await this._acquireLock_async();
        if (lockAcquired) {
          this._checkingFeeds = true;
          FeedsTopMenu.instance.animateCheckFeedButton(false);
          if (resetAutoUpdateInterval) { this._resetAutoUpdateInterval(); }
          await this._preparingListOfFeedsToProcess_async(folderId, '.feedRead, .feedError', browser.i18n.getMessage('sbChecking'), skipOncustomMode);
          await this._processFeedsFromList(folderId, FeedManager._feedsUpdate_async, this._syncThreshold);
        } else if (++retryCount < maxRetries) {
          setTimeout(() => { checkLockAndRetry(); }, 5000);
        } else {
          ErrorHandler.logError('FeedManager._scheduleManualUpdateRetry_async', 'Max retries reached, giving up');
        }
      } catch (e) {
        ErrorHandler.logError('FeedManager._scheduleManualUpdateRetry_async', e);
        if (++retryCount < maxRetries) {
          setTimeout(() => { checkLockAndRetry(); }, 5000);
        }
      }
    };

    checkLockAndRetry();
  }

  get feedProcessingErrors() {
    return this._feedProcessingErrors || 0;
  }

  cleanup() {
    if (this._feedUpdateLockSubscription) {
      this._feedUpdateLockSubscription();
      this._feedUpdateLockSubscription = null;
    }

    if (this._checkingFeeds) {
      this._lockManager.releaseLock_async().catch(e => {
        ErrorHandler.logError('FeedManager.cleanup', e);
      });
    }

    // Unsubscribe all listener subscriptions
    Listener.instance.unsubscribe(ListenerProviders.localStorage, 'asynchronousFeedChecking');
    Listener.instance.unsubscribe(ListenerProviders.localStorage, 'showFeedUpdatePopup');
    Listener.instance.unsubscribe(ListenerProviders.localStorage, 'renderFeeds');
    Listener.instance.unsubscribe(ListenerProviders.localStorage, 'automaticFeedUpdateMinutes');
    Listener.instance.unsubscribe(ListenerProviders.localStorage, 'automaticFeedUpdatesOnStart');
    Listener.instance.unsubscribe(ListenerProviders.localStorage, 'automaticFeedUpdates');
    Listener.instance.unsubscribe(ListenerProviders.localStorage, 'removeExtraData');
    Listener.instance.unsubscribe(ListenerProviders.localStorage, 'syncThreshold');

    // Clear intervals
    clearInterval(this._autoUpdateInterval);
    this._autoUpdateInterval = undefined;
    clearInterval(this._customAutoUpdateInterval);
    this._customAutoUpdateInterval = undefined;
    this._customAutoUpdateGeneration++;
  }

  feedUIStatusHasChanged(feed) {
    if (feed._storedFeed.status == feedStatus.OLD) {
      const toPush = !(this._customFeedsToProcessList.some(fd => fd._storedFeed.id == feed._storedFeed.id));
      if (toPush) {
        this._customFeedsToProcessList.push(feed);
      }
    }
    else {
      const index = this._customFeedsToProcessList.map(fd => fd._storedFeed.id).indexOf(feed._storedFeed.id);
      if (index > -1) {
        this._customFeedsToProcessList.splice(index, 1);
      }
    }
  }

  async _setCustomMode_sbscrb(value) {
    this._customMode = value;
    this._customPreparingListOfFeedsToProcess_async();
    this._customFeedsProcessedList = await LocalStorageManager.getValue_async('customFeedsProcessedList', this._customFeedsProcessedList);
    this._setCustomAutoUpdateInterval_async();
  }

  async _setCustomMilliseconds_sbscrb(value) {
    this._customMilliseconds = value;
    this._setCustomAutoUpdateInterval_async();
  }

  async _customReload_sbscrb() {
    this._customPreparingListOfFeedsToProcess_async();
  }

  async _setCustomAutoUpdateInterval_async() {
    const generation = ++this._customAutoUpdateGeneration;
    clearInterval(this._customAutoUpdateInterval);
    if (!this._customMode) { return; }

    const scheduleNextUpdate = () => {
      if (!this._customMode || generation !== this._customAutoUpdateGeneration) { return; }
      this._customAutoUpdateInterval = setTimeout(async () => {
        await this._customAutomaticFeedUpdate_async();
        scheduleNextUpdate();
      }, this._customMilliseconds);
    };
    scheduleNextUpdate();
  }

  async _customAutomaticFeedUpdate_async() {
    if (this._feedProcessingInProgress) { return; }
    if (this._feedCustomProcessingInProgress) { return; }
    this._feedCustomProcessingInProgress = true;
    try {
      const lockAcquired = await this._acquireLock_async();
      if (!lockAcquired) { return; }

      this._customFeedsProcessedList = await LocalStorageManager.getValue_async('customFeedsProcessedList', []);
      let feeds = this._customFeedsToProcessList.filter(fd => !this._customFeedsProcessedList.includes(fd._storedFeed.id));
      if (!feeds[0]) {
        this._customFeedsProcessedList = [];
        feeds = this._customFeedsToProcessList.filter(fd => !this._customFeedsProcessedList.includes(fd._storedFeed.id));
      }
      //console.log('feeds[0]:', feeds[0]);
      if (feeds[0]) {
        if (feeds[0]._storedFeed) {
          this._customFeedsProcessedList.push(feeds[0]._storedFeed.id);
        }
        await LocalStorageManager.setValue_async('customFeedsProcessedList', this._customFeedsProcessedList);
        await FeedManager._feedsUpdate_async(feeds[0], true);
      }
    }
    catch(e) { console.error(e); }
    finally {
      await this._releaseLock();
      this._feedCustomProcessingInProgress = false;
    }
  }

  async _customPreparingListOfFeedsToProcess_async() {
    try {
      if (this._customPreparingList) { return; }
      this._customPreparingList = true;
      this._updatedFeeds = 0;
      this._customFeedsToProcessList = [];
      this._itemList = [];
      let rootElement = document.getElementById('feedsContentPanel');
      let feedElementList = rootElement.querySelectorAll('.feedRead, .feedError');
      if (feedElementList.length > 0) {
        for (let i = 0; i < feedElementList.length; i++) {
          let feed = null;
          try {
            let feedId = feedElementList[i].getAttribute('id');
            feed = await Feed.new(feedId);
            if (feed.url.includes(customPattern)) {
              this._customFeedsToProcessList.push(feed);
            }
          }
          catch (e) {
            /*eslint-disable no-console*/
            console.error(e);
            /*eslint-enable no-console*/
          }
        }
      }
    }
    finally {
      this._customPreparingList = false;
    }
  }
}
