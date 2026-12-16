import type { ITerminalOptions } from '@xterm/xterm'

/** Monospace stack shared by the terminal emulators and read-only terminal monitor */
export const TERMINAL_FONT_FAMILY = '"Cascadia Mono", Consolas, "SFMono-Regular", monospace'

/** Shared xterm options for the interactive PTY terminal and the read-only AI terminal monitor */
export function buildTerminalOptions(
  isDarkMode: boolean,
  options: { readOnly?: boolean; convertEol?: boolean } = {}
): ITerminalOptions {
  const readOnly = options.readOnly === true
  return {
    convertEol: options.convertEol === true,
    disableStdin: readOnly,
    cursorBlink: !readOnly,
    cursorStyle: 'bar',
    fontSize: 12,
    lineHeight: 1.2,
    fontFamily: TERMINAL_FONT_FAMILY,
    scrollback: 5000,
    allowTransparency: true,
    theme: terminalTheme(isDarkMode)
  }
}

/** xterm.js theme for light/dark app modes (shared by PTY terminal and AI terminal monitor) */
export function terminalTheme(isDarkMode: boolean): Record<string, string> {
  return isDarkMode
    ? {
        background: '#16181d',
        foreground: '#d7dae0',
        cursor: '#7ee787',
        cursorAccent: '#16181d',
        selectionBackground: 'rgba(121,192,255,.28)',
        black: '#484f58',
        red: '#ff7b72',
        green: '#7ee787',
        yellow: '#e3b341',
        blue: '#79c0ff',
        magenta: '#d2a8ff',
        cyan: '#56d4dd',
        white: '#d7dae0',
        brightBlack: '#8b949e',
        brightRed: '#ffa198',
        brightGreen: '#b3f0ae',
        brightYellow: '#f2cc60',
        brightBlue: '#a5d6ff',
        brightMagenta: '#e2c5ff',
        brightCyan: '#9aeef4',
        brightWhite: '#ffffff'
      }
    : {
        background: '#f7f8fa',
        foreground: '#2b3038',
        cursor: '#2b3038',
        cursorAccent: '#f7f8fa',
        selectionBackground: 'rgba(77,107,254,.18)',
        black: '#2b3038',
        red: '#c0392b',
        green: '#0b7a3b',
        yellow: '#a86f0d',
        blue: '#0b5cad',
        magenta: '#7b3fbf',
        cyan: '#0d7f8f',
        white: '#f7f8fa',
        brightBlack: '#9298a4',
        brightRed: '#d64545',
        brightGreen: '#11994d',
        brightYellow: '#c08a12',
        brightBlue: '#1a74c9',
        brightMagenta: '#9455d6',
        brightCyan: '#1a9aab',
        brightWhite: '#ffffff'
      }
}
