Feature: Archiving threads
  Archiving puts a thread away without losing what was said in it. The thread can
  be read and searched but not written in, and the user can bring it back. A live
  thread is one that is not archived.

  Background:
    Given the character "ada"
    And ada has the threads "Garden" and "Roof"

  Rule: An archived thread can be read but not written in

    Scenario: The user archives a thread
      When the user archives "Garden"
      Then the thread is listed as archived
      And what was said in it can still be read
      And ada can still find it when it searches its chat logs

    Scenario: The user writes in an archived thread
      Given "Garden" is archived
      When the user sends a message in "Garden"
      Then Shore refuses because the thread is archived, and says to unarchive it

    Scenario: A reply is being written in the thread
      Given ada is writing a reply in "Garden"
      When the user archives "Garden"
      Then the reply is stopped

    Scenario: The thread is open when it is archived
      Given the user has "Garden" open
      When the user archives "Garden"
      Then the user is taken to the most recently active thread that is left

    Scenario Outline: An archived thread loses its place in the sidebar
      Given "Garden" is <marked>
      When the user archives "Garden" and then unarchives it
      Then "Garden" is no longer <marked>

      Examples:
        | marked |
        | pinned |
        | hidden |

  Rule: The user can keep an archived thread from the character as well

    Scenario: The thread is excluded from search as it is archived
      When the user archives "Garden" with "Exclude from character search" ticked
      Then ada no longer finds what was said in the thread, its older segments included
      And ada does not find it once the thread is unarchived either

  Rule: A character always keeps a live thread

    Scenario: The last live thread
      Given "Roof" is archived
      When the user archives "Garden"
      Then Shore refuses because it is the only thread ada has left

    Scenario: Several threads are archived together or not at all
      Given ada has a third thread, "Taxes", which is already archived
      When the user archives "Garden" and "Taxes" together
      Then Shore refuses because "Taxes" is archived already
      And "Garden" is not archived

  Rule: A thread that was archived on its own comes back with an empty context

    Scenario: The user unarchives a thread
      Given the user archived "Garden"
      When the user unarchives "Garden"
      Then the user can write in it again
      And what was said before is not sent to the model, and stays readable in the last segment

  Rule: An archived thread gives up its ID when a new one wants it

    Scenario: A new thread takes the ID
      Given the thread "garden" was archived on 2026-11-20
      When the user makes a thread with the ID "garden"
      Then the new thread has the ID "garden"
      And the archived one is listed as "garden" with the ID "garden.2026-11-20" and all its history

    Scenario: The thread gets its ID back
      Given the archived thread "garden.2026-11-20" had the ID "garden" before
      And no live thread has the ID "garden"
      When the user unarchives "garden.2026-11-20"
      Then it has the ID "garden" again

    Scenario: The ID is still in use
      Given the archived thread "garden.2026-11-20" had the ID "garden" before
      And a live thread has the ID "garden" now
      When the user unarchives "garden.2026-11-20"
      Then it keeps the ID "garden.2026-11-20"
