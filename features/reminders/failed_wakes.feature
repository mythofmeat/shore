Feature: Wakes that fail
  A wake can fail because the model can't be reached, because the call is
  refused, or because Shore stops partway. A reminder that goes off once would
  then be lost, so Shore keeps it until a wake succeeds or it gives up.

  Background:
    Given the character "ada"
    And wakes are enabled
    And the user has set up notifications

  Rule: A reminder that goes off once is tried again until a wake succeeds or five have failed

    Background:
      Given ada has a reminder "Say that the download is done" that does not repeat

    Scenario: The wake fails
      Given the model can't be reached
      When the reminder comes due
      Then the reminder is back on the list with when the wake failed and why
      And it is due again a minute after the failure

    Scenario: The wake is tried again in the same thread
      Given the first wake for the reminder failed before ada wrote anything
      When the reminder is due again
      Then ada wakes in the thread the first wake made
      And the thread has one opening, which says that the wake is late and why
      And the reminder is off the list once the wake succeeds

    Scenario: Each wait is twice as long as the last
      When the wake fails four times
      Then the waits before the next tries are 1, 2, 4 and 8 minutes

    Scenario: Shore gives up after five failures
      Given the wake has failed four times
      When it fails again
      Then the reminder is taken off the list
      And the failure is logged as an error

    Scenario Outline: The user is told of the first failure and not of each retry
      Given the user has asked to be notified of errors
      When <the wake fails> three times
      Then the user is notified of the failure once

      Examples:
        | the wake fails                                           |
        | the model refuses the wake's call                        |
        | the wake runs out of time before the model has answered  |

    Scenario: A wake the model's safeguards refuse is not tried again
      When the wake fails because the model's safeguards flagged it
      Then the reminder is taken off the list

    Scenario: A check is not run again for another try
      Given the reminder has a check that printed "done"
      And the first wake for the reminder failed
      When the reminder is due again
      Then the check does not run
      And the thread's opening still has "done"

    Scenario: A reminder cancelled during its wake stays cancelled
      Given ada is awake for the reminder
      When the user cancels the reminder
      And the wake fails
      Then the reminder is not put back on the list

  Rule: A wake that was cut off goes on where it stopped

    Background:
      Given ada was awake for a reminder that does not repeat and wrote "Let me look first."
      And the wake then failed

    Scenario: The character carries on
      When the reminder is due again
      Then ada is told in the same thread that the wake was cut off, and why
      And ada sees what was already done

    Scenario: The user is told only what is new
      Given the user was notified with "Let me look first."
      When ada is woken again and writes "Done."
      Then the user is notified with "Done."

    Scenario: The thread is gone when the wake is tried again
      Given the user archived the wake's thread
      When the reminder is due again
      Then ada wakes in a new thread that opens with the reminder

  Rule: A reminder interrupted by a crash is picked up again

    Scenario: The daemon stops during a wake
      Given ada was awake for a reminder that does not repeat when the daemon crashed
      When Shore starts again
      Then the reminder is on the list and is tried again

    Scenario: The character had already finished
      Given ada had finished a reply in the wake's thread when the daemon crashed
      When Shore starts again and the reminder is due
      Then ada is not woken again
      And the user is notified of what ada wrote, if they had not been already

  Rule: A repeating reminder just waits for its next time

    Scenario: The wake for a repeating reminder fails
      Given ada has a reminder that repeats every day
      When the wake for it fails
      Then the failure is logged as an error
      And the reminder is next due at its usual time tomorrow
      And ada's other reminders still go off
