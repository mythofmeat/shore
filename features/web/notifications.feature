Feature: Notifications on the user's devices
  The user turns notifications on for each device on the settings page
  Appearance, with the switch Notify this device. A browser is sent a push,
  which also arrives when Shore is closed there. The desktop app shows a
  notification of its own while it runs. What the user is notified of, and how
  long after it came, is the same for all of them.

  Rule: Notifications are off until the user allows them, on each device

    Scenario: The user turns notifications on
      Given the browser has not been asked about notifications before
      When the user turns on Notify this device
      Then the browser asks the user whether Shore may show notifications

    Scenario: How long they stay on in a browser
      When the user turns on Notify this device in a browser
      Then the browser is notified of what the config announces, also when Shore is closed there
      And that lasts until the user turns it off or signs out in that browser

    Scenario Outline: Notifications that can't be shown
      Given <obstacle>
      When the user opens the settings page Appearance
      Then the user is told that <reason>

      Examples:
        | obstacle                                           | reason                                    |
        | the browser blocks notifications from Shore        | they are blocked in the browser or system |
        | Shore is open over plain HTTP from another machine | they need HTTPS or localhost              |

    Scenario: The daemon can't take the browser's pushes
      Given the daemon refuses the push address that the browser gives it
      When the user turns on Notify this device
      Then the switch stays off, and the user is told why

  Rule: A notification goes once the user has read what it is about

    Background:
      Given Notify this device is on
      And the user has been notified of replies in ada's threads "Garden" and "Roof"

    Scenario: Only the newest one of a thread stays
      When the user is notified of another reply in "Garden"
      Then it takes the place of the one about "Garden", if the device can replace one
      And the one about "Roof" stays

    Scenario: The thread is read while Shore is open on the device
      When the user reads "Garden" there or on another device
      Then the notification about "Garden" goes, if the device can take one away
      And the one about "Roof" stays

    Scenario: The thread was read elsewhere while Shore was closed on the device
      Given the user has closed Shore on the device, and read "Garden" on another one
      When the user opens Shore on the device again
      Then the notification about "Garden" goes, if the device can take one away
      And the one about "Roof" stays

  Rule: A click on a notification leads to what it is about

    Scenario: It is about a thread
      Given the user has been notified of a reply in ada's thread "Roof"
      When the user clicks the notification
      Then an open Shore window comes to the front with "Roof" open, or a new one opens there if there is none

    Scenario: It isn't about a thread
      Given the user has got a push that warns them about their usage
      When the user clicks it
      Then an open Shore window comes to the front, or Shore is opened if there is none

  Rule: The desktop app doesn't announce the thread that is in front in it

    Scenario: The user has left the desktop app open
      Given Notify this device is on in the desktop app and on the user's phone
      And the user has left the room with "Garden" in front in the app
      When the user is notified of a reply in "Garden"
      Then the phone shows the notification, and the app does not
