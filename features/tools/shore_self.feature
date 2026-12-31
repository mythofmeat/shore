Feature: What a character does with shore self
  Inside a shell command, a character can run "shore self" to act on its own
  account: to start a thread with the user, to keep projects and to set
  reminders. Reminders have a feature of their own. The commands act for the
  character whose command they run in, and for no other.

  Background:
    Given the character "ada"
    And ada has the bash tool

  Rule: shore self works only inside a command the character is running

    Scenario: The user can't use it from their own terminal
      When the user runs "shore self project list"
      Then the command fails and says that it only works in a character's command shell

    Scenario: It stops working when the command it was started from ends
      Given ada's model uses Shore's bash
      And ada's command left a program running that uses shore self
      When the command ends and the program runs "shore self project list"
      Then the program's command fails and says that ada's command has already ended

    Scenario Outline: It isn't there in the other commands Shore runs for a character
      When <command> runs "shore self project list"
      Then the command fails

      Examples:
        | command                             |
        | the check of one of ada's reminders |
        | a command in a project's files      |

    Scenario: What shore self can't do is told as an error
      Given ada has no project "Shed"
      When ada runs "shore self project edit Shed --name Barn"
      Then the reason is printed to standard error
      And the command ends with a status other than 0

  Rule: A character can start a thread with the user

    Scenario: The new thread opens with the character's message
      Given ada is writing a reply in the thread "Garden"
      When ada runs "shore self thread new 'The roof is mended'"
      Then a new thread opens with "The roof is mended" as ada's first message
      And the thread is unread for the user
      And ada goes on with its reply in "Garden"

    Scenario: A thread that ada gives a label keeps it as its title
      When ada runs "shore self thread new --label Roof 'The roof is mended'"
      Then the new thread's title is "Roof", and Shore writes no other for it

    Scenario: A thread is started in a project
      Given ada has a project "House"
      When ada runs "shore self thread new --project House 'The roof is mended'"
      Then the new thread is in the project "House"

    Scenario: The message can come from standard input
      When ada runs "shore self thread new --label Roof < roof.md"
      Then the new thread opens with the text of "roof.md"

    Scenario Outline: A thread that can't start as asked isn't started
      Given ada has an archived project "Barn"
      When ada runs "shore self thread new <words>"
      Then Shore refuses because <reason>
      And no thread is made

      Examples:
        | words                               | reason                             |
        | --project Shed 'The roof is mended' | there is no project "Shed"         |
        | --project Barn 'The roof is mended' | the project "Barn" is archived     |
        | '![](gone.png)'                     | the picture "gone.png" isn't there |
        | ''                                  | a thread needs a message           |

  Rule: A character can keep projects

    Scenario: A project is made with instructions and files
      Given ada's workspace has "garden/beds.md"
      When ada runs "shore self project new Garden --instructions 'Keep it short' --file garden/beds.md --file '!date'"
      Then ada has a project "Garden", marked as made by ada, with the instructions and both files
      And every open client shows the project

    Scenario: Only what an edit names changes
      Given ada has a project "Garden" with the file "garden/beds.md"
      When ada runs "shore self project edit Garden --add-file garden/plan.md"
      Then the project has both files, and ada is told what changed
      And ada is told that the project's threads take the change when their prompt is next refreshed

    Scenario: An edit that changes nothing says so
      Given ada has a project "Garden"
      When ada runs "shore self project edit Garden --name Garden"
      Then ada is told that nothing changed

    Scenario: The list tells what each project has
      Given ada has the project "Garden" in the folder "Home", with two threads, one of them archived
      When ada runs "shore self project list"
      Then the list gives the project's name, ID, folder, instructions and files
      And it says that the project has one thread

    Scenario Outline: A project change that can't be made is refused
      Given ada has the projects "House" and "Garden", and an archived project "Barn"
      When ada runs "shore self project <words>"
      Then Shore refuses because <reason>

      Examples:
        | words                          | reason                                                  |
        | new house                      | there is a project "House" already                      |
        | edit Garden --add-file gone.md | the file "gone.md" isn't there                          |
        | edit Barn --name Shed          | "Barn" is archived, and only the user can bring it back |
