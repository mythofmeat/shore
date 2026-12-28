Feature: Pausing and resuming Shore
  The user can pause Shore: the daemon keeps running, but no model is called and
  no reminder wakes a character until the user resumes Shore. Both are done with
  "shore stop" and "shore resume", or in the web client.

  Background:
    Given the character "ada"

  Rule: Pausing cuts off every model call under way

    Scenario: A reply is under way when Shore is paused
      Given ada is writing a reply
      When the user pauses Shore
      Then the model call is cut off at once
      And the reply ends as cancelled, not as failed

    Scenario: A wake is under way when Shore is paused
      Given ada is awake for a reminder that does not repeat
      When the user pauses Shore
      Then the model call is cut off at once
      And the wake has failed, and is tried again after the user resumes Shore

    Scenario: A client that shows something else learns of it too
      Given one client shows a thread of ada's, and another shows the character "bea"
      When the user pauses Shore in one of them
      Then both are told that Shore is paused, and since when

  Rule: While Shore is paused nothing that needs a model is done

    Scenario Outline: What Shore refuses
      Given Shore is paused
      When the user <asks>
      Then Shore refuses because it is paused, and says how to resume it
      And the model is sent nothing

      Examples:
        | asks                                       |
        | regenerates a reply                        |
        | compacts a thread with a handover          |
        | tests an API key                           |
        | runs one of ada's tools by hand            |
        | sends a ping to keep the prompt cache warm |

    Scenario Outline: What still works
      Given Shore is paused
      When the user <asks>
      Then Shore does it as usual

      Examples:
        | asks                                          |
        | reads a thread                                |
        | asks for the status                           |
        | changes a setting                             |
        | signs in to a provider's account              |
        | asks what a compaction would do, as a dry run |

    Scenario: The API key isn't blamed for a call that was cut off
      Given ada is writing a reply with the API key "work"
      When the user pauses Shore
      Then the call isn't tried again
      And the key "work" isn't set aside as failing

  Rule: Shore stays paused until the user resumes it

    Scenario: A restart doesn't start Shore again
      Given Shore is paused
      When the daemon restarts
      Then Shore is still paused, since the same time
      And the daemon's log says so

    Scenario: Pausing twice changes nothing
      Given Shore was paused an hour ago
      When the user pauses Shore again
      Then Shore is still paused since an hour ago

    Scenario Outline: When in doubt, Shore starts paused
      Given the note of whether Shore was paused <problem>
      When Shore starts
      Then Shore is paused

      Examples:
        | problem        |
        | can't be read  |
        | makes no sense |

    Scenario: The user resumes Shore
      Given Shore is paused
      When the user resumes Shore
      Then every connected client is told
      And ada answers the next message

  Rule: The command line says how Shore stands

    Scenario Outline: The answer to each command
      When the user runs "<command>"
      Then it says <answer>

      Examples:
        | command      | answer                                                   |
        | shore stop   | that Shore is paused, since when, and how to resume it   |
        | shore resume | that Shore is running, with model calls and reminders on |
