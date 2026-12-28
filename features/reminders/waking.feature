Feature: Waking a character
  When a reminder comes due the character wakes: it gets a turn without a
  message from the user, in a thread made for that wake. The character can use
  its tools, and whatever it writes in the thread is a message to the user.

  Background:
    Given the character "ada"
    And wakes are enabled

  Rule: Each wake has a new thread that opens with the reminder

    Scenario: The character reads what the reminder is for
      Given ada has a reminder "Water the beans"
      When the reminder comes due
      Then ada wakes in a new thread
      And the thread opens with the reminder's note, when it was set and how often it repeats
      And the opening says that it is not a message from the user

    Scenario: The character is told that the user changed the reminder
      Given ada has set a reminder "Water the beans"
      And the user changed when it is due
      When the reminder comes due
      Then the thread's opening says when the reminder was changed, and that the user changed it

    Scenario: A repeating reminder starts another thread each time
      Given ada has a reminder that repeats every day
      When the reminder has come due on two days
      Then ada has two threads for it

    Scenario: A reminder in a project wakes the character in that project
      Given ada has a reminder in the project "Garden"
      When the reminder comes due
      Then the new thread is in the project "Garden"

    Scenario: A reminder whose project has been archived wakes the character outside it
      Given ada has a reminder in the project "Garden"
      And the project "Garden" has been archived since
      When the reminder comes due
      Then ada wakes in a new thread that is in no project

  Rule: The user hears of a wake only when the character writes something

    Background:
      Given ada has a reminder "Water the beans"
      And the user has set up notifications

    Scenario: A wake in which the character writes
      When ada wakes for the reminder and writes "The beans have mildew"
      Then the thread is unread
      And the user is notified with "The beans have mildew"
      And the thread is named from what ada wrote

    Scenario: A wake in which the character writes nothing is quiet
      When ada wakes for the reminder and writes nothing
      Then the thread is a quiet wake
      And the user is not notified
      And the thread is named from the reminder's note

  Rule: A wake's thread is an ordinary thread

    Scenario: The user replies to a wake
      Given ada woke for a reminder and wrote to the user
      When the user sends "Thanks" in that thread
      Then the model is sent everything from the wake, word for word, before the new message

  Rule: Reminders go off only while wakes are allowed

    Scenario: Wakes are off unless the config turns them on
      Given the user has taken "wakes.enabled" out of the config
      When one of ada's reminders comes due
      Then ada does not wake

    Scenario Outline: A reminder that comes due while wakes are held back waits
      Given <held back>
      And one of ada's reminders has come due
      When <allowed again>
      Then ada wakes for the reminder

      Examples:
        | held back                   | allowed again          |
        | wakes are disabled          | wakes are enabled      |
        | Shore is paused             | the user resumes Shore |
        | a spent budget pauses wakes | the budget starts over |

  Rule: A wake runs for at most half an hour, unless wakes.time_limit says otherwise

    Scenario: Time runs out after the character has written or used a tool
      Given ada is awake for a reminder that does not repeat
      And ada has already used a tool
      When the wake reaches its time limit
      Then the wake is over
      And the reminder is done with

    Scenario: Time runs out before the character has done anything
      Given ada is awake for a reminder that does not repeat
      And the model has not answered
      When the wake reaches its time limit
      Then the wake has failed and is tried again later

    Scenario: Time runs out in the wake for a repeating reminder
      Given ada is awake for a reminder that repeats every day
      And the model has not answered
      When the wake reaches its time limit
      Then the wake has failed, which is logged as an error
      And the reminder is next due at its usual time tomorrow
