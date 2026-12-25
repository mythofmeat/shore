Feature: Notifications
  Shore can tell the user outside of the web client that a character has written
  or that something needs them: with a notification on the computer that Shore
  runs on, through ntfy, or with a command of the user's. The section
  "[notifications]" of the config says how, and for which events.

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
        | via         | delivery                                                                                      |
        | notify_send | it is shown on the desktop of the computer that Shore runs on                                 |
        | ntfy        | it is sent to "notifications.topic" at "notifications.url", which is ntfy.sh unless it is set |
        | command     | "notifications.command" is run, with the title and the text filled in                         |

    Scenario: An ntfy server that needs a token
      Given the config names the variable with the token in "notifications.token_env"
      When Shore sends a notification through ntfy
      Then it is sent with that token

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
      And "notifications.via" is "ntfy" in the main config and "off" in ada's own
      When ada and bea each finish a reply
      Then the user is notified of bea's reply only

  Rule: A notification says who wrote and how the message begins

    Scenario: A character has written
      When the user is notified that ada has written
      Then the title names ada
      And the text is the beginning of the message, up to 200 bytes

    Scenario Outline: The message has a picture
      Given notifications are delivered through <way>
      When ada finishes a reply with a picture in it
      Then the notification has the picture as its <place>

      Examples:
        | way         | place      |
        | ntfy        | attachment |
        | notify_send | icon       |

    Scenario: The picture can't be delivered
      Given the ntfy server refuses pictures
      When ada finishes a reply with a picture in it
      Then the notification is sent without the picture

  Rule: A notification that can't be delivered holds nothing up

    Scenario: The ntfy server doesn't answer
      When the ntfy server doesn't answer within 10 seconds
      Then Shore gives up on that notification and logs why
      And the reply that it was about isn't affected

  Rule: Browsers that the user allowed get the same events

    Scenario Outline: Whatever way the config chooses
      Given the user has turned on "Push to this browser"
      And "notifications.via" is "<via>"
      When ada finishes a reply that took 5 minutes
      Then the notification is pushed to that browser

      Examples:
        | via  |
        | off  |
        | ntfy |
