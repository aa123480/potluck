'use strict';

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const DEFAULTS = {
  position: null, // { x, y } of the widget's top-left corner
  expanded: false,
  tab: 'island',
  alwaysOnTop: true,
  opacity: 1,
  appearance: 'system', // system | light | dark
  launchAtLogin: false,
  withClaudeApp: 'show', // show | follow | off — see onClaudeApp in main.js
  hotkey: 'CommandOrControl+Shift+Space', // shows or hides the widget
  atLimit: 'auto', // auto (after a countdown) | ask | off: what happens to your session at Claude's limit
  shareUsage: true, // show your usage to your Potluck teammates
  accountUsage: true, // read your plan's real limits with your Claude Code login
  blockTokenBudget: 0, // only for the estimate when account usage is off: 0 = your busiest past window
  claudeDir: '', // '' = ~/.claude
};

class Settings {
  constructor() {
    this.file = path.join(app.getPath('userData'), 'settings.json');
    this.data = { ...DEFAULTS };
    try {
      Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch {
      /* first run */
    }
  }

  get() {
    return { ...this.data };
  }

  set(patch) {
    for (const k of Object.keys(patch)) if (k in DEFAULTS) this.data[k] = patch[k];
    this._save();
    return this.get();
  }

  _save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
    } catch (e) {
      console.error('Could not save settings:', e);
    }
  }
}

module.exports = { Settings, DEFAULTS };
