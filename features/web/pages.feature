Feature: The pages beside the conversation
  Beside the conversation the web client has other pages: Projects, a page for
  each project, Activity, Hidden, Archived and the settings. This is about
  getting to them and back, and about Activity, Hidden and Archived. Activity
  lists the reminders that will wake the character and the wakes there were.

  Background:
    Given the web client is open on the character "ada"

  Rule: The address says what is open, so that a reload, a bookmark and Back lead to it

    Scenario Outline: A reload shows the same page again
      Given <page> is open
      When the user reloads the web client
      Then <page> is open again

      Examples:
        | page                                             |
        | the thread "Garden"                              |
        | the Projects page, showing the folder "Home"     |
        | the page of the project "House"                  |
        | Activity, showing the quiet wakes in "House"     |
        | the page for a new thread in the project "House" |
        | the settings page Appearance                     |

    Scenario: Back goes through the threads and pages that were opened
      Given the user opened the thread "Garden", then "Roof", then Activity
      When the user goes back twice
      Then the thread "Garden" is open

    Scenario: Choosing what a page shows is not a step to go back through
      Given the user opened the Projects page from the thread "Garden" and chose the folder "Home" there
      When the user goes back
      Then the thread "Garden" is open

    Scenario: Shore's plain address opens where this browser last was
      Given this browser last had ada's thread "Garden" open
      When the user opens Shore's address without naming a thread
      Then ada's thread "Garden" is open

    Scenario Outline: An address that names something Shore doesn't have
      Given Shore has no <missing>
      When the user opens an address that names the <missing>
      Then another <kind> opens
      And the user is told that the <missing> was not found and what was opened instead

      Examples:
        | missing         | kind      |
        | thread "Roof"   | thread    |
        | character "cal" | character |

    Scenario: An address whose character can't be used
      Given Shore was started with a mistake in ada's own config
      When the user opens the address of ada's thread "Garden"
      Then the user is told what is wrong
      And can choose another character

    Scenario: The tab's title says what is open and how much is unread
      Given ada has 1 unread message in the thread "Roof" and bea has 2 in one of its threads
      When the user opens ada's thread "Garden"
      Then the tab's title has the number 3, "Garden" and "ada"

  Rule: Activity lists what will wake the character and what has

    Scenario: The five lists of Activity
      Given ada has 2 reminders at a set time and 1 on a trigger
      And ada has woken 4 times, and wrote to the user in 1 of those wakes
      When the user opens Activity
      Then the reminders at a set time are listed
      And the user can choose between these lists:
        | list         | how many are in it |
        | Scheduled    | 2                  |
        | On trigger   | 1                  |
        | All wakes    | 4                  |
        | Quiet wakes  | 3                  |
        | Wrote to you | 1                  |

    Scenario: What is said of a scheduled reminder
      Given ada set a reminder in the thread "Garden" that repeats every day
      And the user has changed the reminder since
      When the user opens Activity
      Then the reminder has its note, its project, when it is next due and that it is daily
      And it links to the thread "Garden", where it was set
      And it says when the user changed it

    Scenario: What is said of a reminder on a trigger
      Given ada has a reminder that is checked every 10 minutes and has woken it before
      When the user opens the list On trigger
      Then the reminder says how often it has woken ada, and that it is checked every 10 minutes
      And it links to the last wake it caused
      And it gives no time at which it is due

    Scenario Outline: How often a trigger wakes the character is counted over the last 7 days
      Given ada has a reminder on a trigger that was set <age> days ago
      And it has woken ada <wakes>
      When the user opens the list On trigger
      Then the reminder says "<says>"

      Examples:
        | age | wakes                       | says                      |
        | 30  | 0 times                     | No wakes yet              |
        | 30  | once, 8 days ago            | No wakes in the last week |
        | 30  | 3 times in the last 7 days  | About 3 wakes a week      |
        | 30  | 42 times in the last 7 days | About 6 wakes a day       |
        | 2   | 4 times                     | About 2 wakes a day       |

    Scenario: A wake that failed is shown on its reminder
      Given waking ada for a reminder has failed and is being tried again
      When the user opens Activity
      Then the reminder says why waking failed and links to the thread it is tried again in
      And that thread is not listed among the wakes

    Scenario: A reminder that waits while wakes are paused says so
      Given a reminder of ada's has come due while wakes are paused
      When the user opens Activity
      Then the reminder says which budget or plan limit pauses wakes, and when that starts over
      And it links to the settings page Usage & limits

    Scenario: The newest wakes come first, 30 at a time
      Given ada has woken 40 times
      When the user opens the list All wakes
      Then the 30 newest are listed, each marked Running, Quiet or Wrote to you
      And Show older lists the other 10 as well

    Scenario: Activity is narrowed to one project
      Given ada has reminders and wakes in the project "House" and outside any project
      When the user chooses the project "House" on the Activity page
      Then all five lists and their numbers are about "House" alone

    Scenario: A new reminder is shown in the list it went to
      Given the user is looking at the list Quiet wakes
      When the user adds a reminder on a trigger from the Activity page
      Then the list On trigger is shown, with the new reminder in it

  Rule: Hidden and Archived are where the user finds what was put away, and brings it back

    Scenario: A hidden thread is shown again
      Given the user has hidden the thread "Taxes"
      When the user chooses Show beside "Taxes" on the Hidden page
      Then "Taxes" is in the sidebar again

    Scenario: Threads archived with their project are listed under it, not one by one
      Given the user archived the project "House" with its 3 threads, and the thread "Taxes" by itself
      When the user opens Archived
      Then "House" is listed as a project with 3 threads
      And "Taxes" is the only one listed as a thread

    Scenario Outline: The search on Archived finds any archived thread
      Given the thread "Roof" was archived with its project "House"
      When the user searches on Archived for <words>
      Then "Roof" is found

      Examples:
        | words              |
        | the thread's name  |
        | the thread's ID    |
        | its project's name |

    Scenario: An archived project is brought back
      Given the user archived the project "House" with its 3 threads
      When the user chooses Unarchive beside "House" on Archived
      Then "House" and its threads are live again
      And the user is told how many threads came back
