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

  Rule: The user is notified of what is still unread 5 seconds after it came

    Background:
      Given the user has set up notifications
      And ada has a thread "Garden"

    Scenario Outline: What the user is notified of
      When there is <news> in "Garden"
      And the user has not read it 5 seconds later
      Then the user is notified

      Examples:
        | news                                       |
        | a finished reply, however quick it was     |
        | a reply that the user asked for and failed |
        | a message that ada wrote in a wake         |

    Scenario Outline: A reply that was stopped
      Given ada is writing a reply in "Garden"
      When the user <what stops it>
      Then the user is not notified of the reply that was stopped

      Examples:
        | what stops it                        |
        | stops the reply                      |
        | sends another message in "Garden"    |
        | edits an earlier message in "Garden" |
        | archives "Garden"                    |

    Scenario: The user reads it in time
      Given Shore is open on the user's phone and laptop
      When ada finishes a reply in "Garden", and the user reads it on the laptop within 5 seconds
      Then the user is not notified on either of them

    Scenario: The user is reading another thread
      Given ada's thread "Roof" is open in front of the user
      When ada finishes a reply in "Garden"
      And the user has not read it 5 seconds later
      Then the user is notified

    Scenario Outline: The thread is in front on a computer that nobody touches
      Given "Garden" is open on the user's laptop, in the window that has the focus
      And nobody is touching the mouse or the keyboard
      When ada finishes a reply in "Garden"
      And <what the user does>
      Then <outcome>

      Examples:
        | what the user does                        | outcome                                            |
        | the user scrolls down half a minute later | the user is not notified                           |
        | the user has left the room                | the user is notified a minute after the reply came |

    Scenario: Shore stops before the time is up
      Given ada finished a reply in "Garden" 2 seconds ago, and the user has not read it
      When Shore stops
      Then the user is notified before it has stopped

  Rule: The user chooses the events

    Scenario Outline: What each event is
      Given "<event>" is one of the "notifications.events"
      When <what happens>
      Then the user is notified

      Examples:
        | event              | what happens                                             |
        | message_complete   | ada finishes a reply to the user, or it fails            |
        | autonomous_message | ada has written something after a reminder woke it       |
        | usage_warning      | the use of a budget or a plan reaches a warning          |
        | error              | a reply fails, or a wake ends in an error the first time |

    Scenario: The events that are on by default
      Given "notifications.via" is set, and "notifications.events" is not
      When there is something to notify the user of
      Then it is sent for a finished reply, a failed one, and what ada wrote when a reminder woke it
      And it is not sent for a failed wake or a usage warning

    Scenario: An event that Shore doesn't have
      Given "notifications.events" has the event "message_read"
      When Shore starts
      Then Shore refuses to start, and says that it doesn't have "message_read" and which events it has

    Scenario: A config that still leaves out quick replies
      Given the config sets "notifications.min_generation_duration" to "30s", which Shore no longer has
      When ada finishes a reply that took 10 seconds, and the user doesn't read it
      Then the user is notified

    Scenario: Each character has its own settings
      Given another character, "bea"
      And "notifications.via" is "notify_send" in the main config and "off" in ada's own
      When ada and bea each finish a reply
      Then the user is notified of bea's reply only

  Rule: A notification says who wrote, where, and how the message begins

    Scenario: A character has written
      When the user is notified that ada has written in its thread "Garden"
      Then the title is "Garden · ada"
      And the text is the beginning of the message, up to 200 bytes

    Scenario: A reply with tool calls in it
      When the user is notified of a reply that says something before a tool call and after it
      Then the text is the beginning of what ada said last

    Scenario: A reply has failed
      When the user is notified that a reply has failed
      Then the text is "Response failed:" and what went wrong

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
      Given the user has turned on "Notify this device" in a browser
      And "notifications.via" is "<via>"
      When ada finishes a reply that the user doesn't read
      Then the notification is pushed to that browser

      Examples:
        | via     |
        | off     |
        | command |
