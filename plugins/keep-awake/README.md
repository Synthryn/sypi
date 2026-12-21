# Keep Awake (optional)

`@synthryn/sypi-keep-awake` is separately installed; core neither imports nor bundles it. While SyPi is working on a run it keeps
the computer from going to sleep, so a long task is not cut short when you walk away. It adds no command and no prompt
text, and **does nothing until you turn it on**.

## Setting (Settings > Plugins)

| Setting                                  | Default | Meaning                                                                              |
| ---------------------------------------- | ------- | ------------------------------------------------------------------------------------ |
| Keep the computer awake while SyPi works | off     | Hold only while a run is active                                                      |
| Longest hold (hours)                     | 12      | A hold is let go after this long even if the end of the run was never seen (1 to 48) |

## What it runs

Exactly one program, with a fixed argument list and no shell:

| System | Command                                                                                 |
| ------ | --------------------------------------------------------------------------------------- |
| macOS  | `/usr/bin/caffeinate -i -w <plugin pid>`: no idle sleep; the display may still turn off |
| Linux  | `/usr/bin/systemd-inhibit --what=idle … /usr/bin/tail --pid=<plugin pid> -f /dev/null`  |

Other systems: nothing runs.

A hold starts when a run starts and ends when the last active run ends (stopped, failed, cancelled or finished). Because
both commands are tied to the plugin's own process, the hold also ends if the plugin or SyPi crashes, and when the
package is turned off or removed. A program that cannot be started is reported as a plugin diagnostic and holds nothing;
the next run tries again.
