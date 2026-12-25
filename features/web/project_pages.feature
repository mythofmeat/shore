Feature: The Projects page and a project's page
  The Projects page lists the character's live projects, which are those that
  are not archived. Each project also has a page of its own, with its threads,
  its reminders and what it adds to its threads.

  Background:
    Given the web client is open on the character "ada"

  Rule: The Projects page says what is in each project and what runs there

    Scenario: What is said of a project
      Given the project "House" is in the folder "Home"
      And it has 4 threads and a reminder that repeats every day
      When the user opens the Projects page
      Then the row for "House" has its folder, its 4 threads and when it was last active
      And it says that something runs in the background daily

    Scenario: A reply being written shows on its project
      Given ada is writing in a thread of the project "House"
      When the user opens the Projects page
      Then the row for "House" shows that a reply is being written

    Scenario: The projects last active are listed first
      Given ada has these projects:
        | project | last active | reminders |
        | Kitchen | never       | none      |
        | Garden  | never       | one       |
        | House   | yesterday   | none      |
      When the user opens the Projects page
      Then the order is "House", "Garden", "Kitchen"

    Scenario Outline: A click on a heading sorts the projects by it
      Given the projects are listed by when they were last active
      When the user clicks the heading <heading>
      Then the projects are listed <order>

      Examples:
        | heading           | order                                      |
        | Project           | by name                                    |
        | Threads           | by their number of threads, the most first |
        | In the background | by how often they wake ada, the most first |

    Scenario: A second click turns the order round, and the order is kept
      Given the user has sorted the projects by their number of threads, the most first
      When the user clicks the heading Threads again
      Then the project with the fewest threads is first
      And the projects stay in that order, in the user's other browsers as well

  Rule: The user sorts projects into folders on the Projects page

    Scenario: One folder's projects
      Given the projects "House" and "Garden" are in the folder "Home" and "Kitchen" is in none
      When the user chooses the folder "Home" on the Projects page
      Then only "House" and "Garden" are listed

    Scenario: A folder keeps its place under a new name
      Given the folder "Home" is pinned to the sidebar and chosen on the Projects page
      When the user renames the folder to "Cottage"
      Then the folder "Cottage" is pinned in its place and chosen on the page

    Scenario: Removing a folder leaves its projects
      Given the folder "Home" has 2 projects and is pinned to the sidebar
      When the user removes the folder
      Then the 2 projects are still there, in no folder
      And the folder is no longer pinned

  Rule: A project's page gathers what belongs to it

    Scenario: What the page of a project shows
      Given the project "House" has threads, reminders, instructions and files
      When the user opens the page of "House"
      Then its threads are listed, the one with the latest message first
      And its reminders, its instructions and its files are shown
      And its latest changes are listed with who made each

    Scenario: Quiet wakes are counted on the project's page
      Given ada woke 5 times in the project "House" without writing to the user
      When the user opens the page of "House"
      Then none of those threads is listed
      And there is a link that says 5 quiet wakes and opens them on Activity

    Scenario: A new project opens once it is made
      Given the user has chosen New project
      When the user names it "House" and creates it
      Then the page of "House" opens

    Scenario: The page of an archived project
      Given the project "House" is archived
      When the user opens the page of "House"
      Then the threads archived with it are listed and can be opened
      And the project can be unarchived, but not edited, pinned or given threads

  Rule: The user can archive several of a project's threads at once

    Scenario: The ticked threads are archived
      Given the user has chosen Select on the page of "House" and ticked the threads "Roof" and "Taxes"
      When the user chooses to archive the 2 threads and confirms
      Then "Roof" and "Taxes" are archived and the project's other threads are not

    Scenario: Ticks are kept while the user looks at a thread
      Given the user has ticked the threads "Roof" and "Taxes" on the page of "House"
      When the user opens "Taxes" and returns to the page
      Then both threads are still ticked

  Rule: Before a project is archived the user is told what goes with it

    Scenario: The user is asked before a project is archived
      Given the project "House" has 3 threads and a reminder, and one of the threads is open
      When the user chooses to archive "House"
      Then the user is told that the threads are archived with the project and come back with it
      And that ada no longer sees them in its overview, though they can still be searched
      And that the reminder still goes off, in a thread outside the project
      And that Shore will switch to another thread
      And nothing is archived until the user confirms

  Rule: While Shore can't be reached only pins can be changed on these pages

    Scenario: The Projects page while the connection is lost
      Given the web client has lost its connection to Shore
      When the user opens the Projects page
      Then projects and folders can still be pinned and unpinned
      And projects can't be made, edited, moved or archived
