Feature: Reminders with a check
  A reminder can carry a check: a shell command that runs in the character's
  workspace when the reminder comes due and decides whether to wake it. A
  repeating reminder with a check works as a trigger, looking often and waking
  the character only when there is something to see.

  Background:
    Given the character "ada"
    And wakes are enabled

  Rule: A check that succeeds wakes the character only when it prints something

    Background:
      Given ada has a reminder "See to the beds" with the check "cat dry-beds.txt", repeating every hour

    Scenario: The check prints something
      Given the check prints "Bed 3"
      When the reminder comes due
      Then ada wakes in a new thread
      And the thread's opening has what the check printed after the note

    Scenario: The check prints nothing
      Given the check prints nothing
      When the reminder comes due
      Then ada does not wake
      And no thread is made
      And the reminder is next due an hour later

    Scenario: The check of a reminder that goes off once prints nothing
      Given ada has a reminder with a check that does not repeat
      And the check prints nothing
      When the reminder comes due
      Then ada does not wake
      And the reminder is taken off the list

    Scenario: Long output is cut
      Given the check prints 5,000 characters
      When the reminder comes due
      Then the thread's opening has the first 2,000 of them and says that the rest was cut

  Rule: A failing check is never lost

    Scenario: The check of a repeating reminder fails
      Given ada has a reminder that repeats every hour and whose check exits with status 3
      When the reminder comes due
      Then ada does not wake
      And the reminder is listed with when its check failed and why
      And the reminder is next due an hour later

    Scenario: The next thread the character opens says that the check is failing
      Given the last run of a reminder's check failed
      When the user sends the first message in a new thread
      Then ada's overview shows the reminder with the check's failure

    Scenario: A check that works again clears the failure
      Given the last run of a reminder's check failed
      When the reminder comes due and its check exits with status 0
      Then the reminder is listed without a failure

    Scenario: The check of a reminder that goes off once fails
      Given ada has a reminder "Say that the download is done" whose check exits with status 7
      And the reminder does not repeat
      When the reminder comes due
      Then ada wakes in a new thread
      And the thread's opening gives the check's failure before the note
      And the opening warns that what the note says may not have happened

    Scenario: A check that runs too long is stopped
      Given wakes.check_time_limit is "60s"
      And ada has a reminder whose check runs for 5 minutes
      When the reminder comes due
      Then the check is stopped after 60 seconds
      And it counts as failed because it timed out

  Rule: A check belongs to its reminder

    Scenario: The check runs in the folder chosen for it
      Given ada has a reminder whose check runs in the workspace folder "garden"
      When the reminder comes due
      Then the check runs in the folder "garden"
      And it runs as the same user as ada's tools

    Scenario: The check can tell which reminder it runs for
      Given ada has reminder 3 with a check
      When reminder 3 comes due
      Then the check runs with SHORE_REMINDER set to 3

    Scenario: Changing the check forgets why the old one failed
      Given ada has a reminder whose check last failed
      When the user gives the reminder a different check
      Then the reminder is listed without a failure

    Scenario: Taking the check away makes the reminder wake the character every time
      Given ada has a reminder with a check, repeating every hour
      When the user takes the check off the reminder
      Then ada wakes each time the reminder comes due
