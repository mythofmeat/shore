Feature: Projects
  A project groups a character's threads that belong together. It can have
  instructions, files, a model and an effort of its own, which hold for every
  thread in it, and it can be kept in a folder with other projects.

  Background:
    Given the character "ada"

  Rule: Every thread in a project gets its instructions and its files

    Scenario: The user makes a project
      When the user runs "shore project new 'Album club' --instructions 'One album a week.' --file club/so-far.md"
      Then ada has a project "Album club" with those instructions and that file

    Scenario: A thread is started in the project
      Given the project "House" has instructions and a file "house/plan.md"
      When the user sends the first message in a new thread in "House"
      Then the thread's system prompt holds the project's name, its instructions and the text of "house/plan.md"

    Scenario Outline: A thread in use gets the changes when its prompt is refreshed
      Given ada has a thread "Garden" in which the user has just sent a message
      When <something changes>
      Then the next message in "Garden" is sent with the prompt the thread had
      And the change reaches ada after a long pause, or when the prompt of "Garden" is refreshed

      Examples:
        | something changes                                |
        | the user moves "Garden" into the project "House" |
        | the user changes the instructions of its project |
        | the user adds a file to its project              |

  Rule: A project's name is used by one project at a time

    Scenario Outline: A project name that can't be used is refused
      Given ada has a project "House"
      When the user makes a project with <a name>
      Then Shore refuses and says why

      Examples:
        | a name                  |
        | the name "house"        |
        | an empty name           |
        | a name of 81 characters |

    Scenario: A project keeps its ID under a new name
      Given ada has a project "House" with the ID "house"
      When the user runs "shore project set house --name 'The house'"
      Then the project is listed as "The house" with the ID "house"

  Rule: Threads without a model or an effort of their own use the project's

    Scenario: The project's model is changed
      Given ada's threads "Garden" and "Roof" are in the project "House"
      And "Roof" has a model of its own
      When the user gives "House" the model "large"
      Then the next message in "Garden" is answered by "large"
      And the next one in "Roof" is still answered by the thread's own model

    Scenario: The new model doesn't offer the project's effort
      Given the project "House" has an effort that the model "small" does not offer
      When the user gives "House" the model "small" and says nothing of the effort
      Then the project has the model "small" and no effort of its own

  Rule: Projects can be kept in folders

    Scenario: A folder is spelled one way
      Given ada has a project in the folder "Home"
      When the user makes a project in the folder "home"
      Then both projects are in the folder "Home"

    Scenario: A folder is renamed
      Given ada has two projects in the folder "Home", and one of them is archived
      When the user runs "shore project folder rename Home Family"
      Then both projects are in the folder "Family"

    Scenario: A folder gets the name of another one
      Given ada has projects in the folder "Home" and others in the folder "Family"
      When the user renames "Home" to "Family"
      Then all of them are in the folder "Family"

    Scenario: A folder is removed
      Given ada has projects in the folder "Home"
      When the user runs "shore project folder remove Home"
      Then the projects are still there, in no folder

  Rule: Each change to a project is recorded with who made it

    Scenario: The user and the character change a project
      When the user renames a project, and ada later adds a file to it
      Then the project's record has both changes, each with its time and who made it

    Scenario: Nothing is different
      When the user saves a project as it was
      Then nothing is added to the project's record

  Rule: Archiving a project archives its threads with it

    Scenario: The user archives a project
      Given ada's threads "Garden" and "Roof" are in the project "House", and "Taxes" is not
      When the user archives "House"
      Then "Garden" and "Roof" are archived, and "Taxes" is not
      And a reply that was being written in one of them is stopped

    Scenario: The user unarchives a project
      Given the user archived "Garden" on its own, and later its project "House" with "Roof" in it
      When the user unarchives "House"
      Then "Roof" is back, and what was said in it is sent to the model again
      And "Garden" is still archived

    Scenario: The user unarchives one of its threads
      Given "Garden" and "Roof" were archived with their project "House"
      When the user unarchives "Garden"
      Then "House" is no longer archived, and what was said in "Garden" is sent to the model again
      And "Roof" is still archived

    Scenario: All of the character's live threads are in the project
      Given every live thread that ada has is in the project "House"
      When the user archives "House"
      Then Shore refuses because ada would have no thread left
      And nothing is archived

  Rule: An archived project can only be read or brought back, though its folder can still be renamed

    Scenario Outline: The user changes an archived project
      Given ada's project "House" is archived
      When the user <does something with it>
      Then Shore refuses because the project is archived

      Examples:
        | does something with it      |
        | renames it                  |
        | gives it other instructions |
        | makes a thread in it        |
        | moves a thread into it      |

    Scenario: A thread of an archived project is forked
      Given "Garden" was archived with its project "House"
      When the user forks "Garden"
      Then the fork is in no project
