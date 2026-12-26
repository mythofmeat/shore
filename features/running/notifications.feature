Feature: Notifications
  Shore can tell the user outside of the web client that a character has written
  or that something needs them: with a notification on the computer that Shore
  runs on, or with a command of the user's. The section "[notifications]" of the
  config says how, and for which events.

  Background:
    Given the character "ada"

  Rule: Notifications are off until the user chooses a way to deliver them

    Scenario: A new installation
      Given the config says nothing about notifications
      When ada finishes a reply
      Then no notification is sent

    Scenario Outline: The ways to deliver one
      Given the config sets "notifications.via" to "<via>"
      When there is something to notify the user of
      Then <delivery>

      Examples:
        | via         | delivery                                                              |
        | notify_send | it is shown on the desktop of the computer that Shore runs on         |
        | command     | "notifications.command" is run, with the title and the text filled in |

    Scenario: A config that still delivers through ntfy
      Given the config sets "notifications.via" to "ntfy", which Shore no longer has
      When Shore starts
      Then notifications are delivered as if it were "off"

  Rule: The user chooses the events

    Scenario Outline: What each event is
      Given "<event>" is one of the "notifications.events"
      When <what happens>
      Then the user is notified

      Examples:
        | event              | what happens                                             |
        | message_complete   | ada finishes a reply to the user                         |
        | autonomous_message | ada has written something after a reminder woke it       |
        | usage_warning      | the use of a budget or a plan reaches a warning          |
        | error              | a reply fails, or a wake ends in an error the first time |

    Scenario: The events that are on by default
      Given "notifications.via" is set, and "notifications.events" is not
      When there is something to notify the user of
      Then it is sent for a finished reply and for what ada wrote when a reminder woke it
      And it is not sent for an error or a usage warning

    Scenario: An event that Shore doesn't have
      Given "notifications.events" has the event "message_read"
      When Shore starts
      Then Shore refuses to start, and says that "notifications.events" has an unknown event

    Scenario: Quick replies are kept quiet
      Given "notifications.min_generation_duration" is "30s"
      When ada finishes a reply that took 10 seconds
      Then no notification is sent

    Scenario: Each character has its own settings
      Given another character, "bea"
      And "notifications.via" is "notify_send" in the main config and "off" in ada's own
      When ada and bea each finish a reply
      Then the user is notified of bea's reply only

  Rule: A notification says who wrote and how the message begins

    Scenario: A character has written
      When the user is notified that ada has written
      Then the title names ada
      And the text is the beginning of the message, up to 200 bytes

    Scenario: The message has a picture
      Given "notifications.via" is "notify_send"
      When ada finishes a reply with a picture in it
      Then the notification has the picture as its icon

  Rule: A notification that can't be delivered holds nothing up

    Scenario: The command fails
      Given "notifications.via" is "command"
      When the command ends with an error
      Then Shore logs why
      And the reply that the notification was about isn't affected

  Rule: Browsers that the user allowed get the same events

    Scenario Outline: Whatever way the config chooses
      Given the user has turned on "Push to this browser"
      And "notifications.via" is "<via>"
      When ada finishes a reply that took 5 minutes
      Then the notification is pushed to that browser

      Examples:
        | via     |
        | off     |
        | command |
