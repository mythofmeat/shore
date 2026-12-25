Feature: Devices
  A device is anything that is signed in to a daemon: a browser, a command line
  or an automation key, which is for scripts. Each can be signed out on its own.
  They are listed on the settings page Devices and by "shore devices".

  Rule: Every sign-in is listed as a device

    Scenario: The list on the command line
      Given a browser, a command line and an automation key are signed in
      When the user runs "shore devices"
      Then each is listed with an id, its name, what it is and when it was last used
      And the command line that asks is marked as the current one

    Scenario Outline: The name of a browser
      Given the user signs in with <browser>
      When they look at the devices
      Then it is called "<name>"

      Examples:
        | browser                  | name               |
        | Firefox on Linux         | Firefox on Linux   |
        | the desktop app on a Mac | Shore app on macOS |
        | Safari on an iPhone      | Safari on iPhone   |

    Scenario Outline: A name that Shore refuses
      When the user names a command line or an automation key with <name>
      Then Shore refuses because a name has 1 to 64 characters, without control characters

      Examples:
        | name                    |
        | only spaces             |
        | more than 64 characters |

  Rule: A device that is signed out can't be used any more

    Scenario: The user signs out a lost laptop
      Given the user finds its id with "shore devices"
      When the user runs "shore devices sign-out" with that id
      Then that device needs the password again
      And nothing on the other devices changes

    Scenario: A browser that is in use is signed out
      Given a browser shows the web client
      When it is signed out from another device
      Then its connection is closed at once

    Scenario: No device has the id
      When the user runs "shore devices sign-out" with an id that isn't in the list
      Then the command fails and says that no device has it

    Scenario: A restart signs nobody out
      Given a browser, a command line and an automation key are signed in
      When the daemon restarts
      Then all three are still signed in

  Rule: Only so many browsers stay signed in

    Scenario Outline: One more than there is room for
      Given "daemon.web.max_connections" is 16, and 32 browsers are signed in
      And the daemon <has restarted> since then
      When another browser signs in
      Then the browser <which one> is signed out

      Examples:
        | has restarted    | which one                         |
        | hasn't restarted | that signed in first              |
        | has restarted    | whose sign-in would run out first |

  Rule: An automation key can only do what it was made for

    Scenario: The user makes a key
      When the user makes the automation key "doorbell" that may only send messages
      Then the key is shown once
      And the daemon keeps only a digest, so it can't be shown again

    Scenario: The key is used
      Given the character "ada", and the automation key "doorbell" that may only send messages
      When a script sends ada a message with it
      Then ada answers, as for any other message

    Scenario Outline: Something else is asked for with the key
      Given the automation key "doorbell" may only send messages
      When a script uses it to <do>
      Then Shore refuses because the key may not do that

      Examples:
        | do                      |
        | read the usage          |
        | change a setting        |
        | list the devices        |
        | sign out another device |

    Scenario: A key that may do nothing
      When the user makes an automation key without choosing what it may do
      Then Shore refuses because a key needs at least one operation
